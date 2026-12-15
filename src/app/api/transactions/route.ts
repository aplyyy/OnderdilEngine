import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { logSecurityEvent } from "@/lib/security";

export async function GET(req: NextRequest) {
  try {
    const searchParams = req.nextUrl.searchParams;
    const query = searchParams.get("q") || "";

    const where: Record<string, unknown> = {};
    if (query.trim()) {
      where.OR = [
        { invoiceNumber: { contains: query.trim() } },
        { serviceOrder: { plateNumber: { contains: query.trim() } } },
        { serviceOrder: { customerName: { contains: query.trim() } } },
      ];
    }

    const transactions = await prisma.transaction.findMany({
      where,
      include: {
        cashier: { select: { id: true, name: true, username: true } },
        serviceOrder: {
          include: {
            items: { include: { sparepart: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ transactions });
  } catch (error) {
    console.error("Error fetching transactions:", error);
    return NextResponse.json({ error: "Gagal mengambil data transaksi." }, { status: 500 });
  }
}

const money = z.number().finite().min(0).max(1_000_000_000);

const transactionSchema = z.object({
  serviceOrderId: z.string().min(1).nullish(),
  items: z
    .array(
      z.object({
        sparepartId: z.string().min(1),
        quantity: z.number().int().positive().max(10_000),
      })
    )
    .max(100)
    .optional(),
  serviceFee: money.default(0),
  discount: money.default(0),
  tax: money.default(0),
  paidAmount: money,
  paymentMethod: z.enum(["CASH", "QRIS", "TRANSFER", "DEBIT"]).default("CASH"),
});

export async function POST(req: NextRequest) {
  const session = await getSession(req);
  if (!session || (session.role !== "ADMIN" && session.role !== "KASIR")) {
    return NextResponse.json({ error: "Akses ditolak. Transaksi hanya dapat diproses oleh Kasir atau Admin." }, { status: 403 });
  }

  try {
    const parsed = transactionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join(".") || "body";
      return NextResponse.json({ error: `Data transaksi tidak valid (${field}).` }, { status: 400 });
    }
    const { serviceOrderId, serviceFee, discount, tax, paidAmount, paymentMethod } = parsed.data;

    // Gabungkan baris dengan part yang sama agar cek stok memakai jumlah total
    const quantities = new Map<string, number>();
    for (const item of parsed.data.items ?? []) {
      quantities.set(item.sparepartId, (quantities.get(item.sparepartId) ?? 0) + item.quantity);
    }
    const items = Array.from(quantities, ([sparepartId, quantity]) => ({ sparepartId, quantity }));

    if (items.length === 0 && serviceFee <= 0) {
      return NextResponse.json({ error: "Transaksi tidak boleh kosong." }, { status: 400 });
    }

    // 1. Calculate items total and check stock availability
    let totalParts = 0;
    const partsToUpdate: { id: string; newStock: number; name: string }[] = [];

    for (const item of items) {
      const part = await prisma.sparepart.findUnique({ where: { id: item.sparepartId } });
      if (!part) {
        return NextResponse.json({ error: `Suku cadang dengan ID ${item.sparepartId} tidak ditemukan.` }, { status: 400 });
      }
      if (part.stock < item.quantity) {
        return NextResponse.json(
          { error: `Stok ${part.name} tidak mencukupi (Tersisa: ${part.stock}, Diminta: ${item.quantity}).` },
          { status: 400 }
        );
      }
      totalParts += part.sellPrice * item.quantity;
      partsToUpdate.push({
        id: part.id,
        newStock: part.stock - item.quantity,
        name: part.name,
      });
    }

    const totalService = serviceFee;
    const subtotal = totalParts + totalService;
    if (discount > subtotal) {
      return NextResponse.json({ error: "Diskon tidak boleh melebihi subtotal." }, { status: 400 });
    }
    const grandTotal = subtotal - discount + tax;

    if (paidAmount < grandTotal) {
      return NextResponse.json(
        { error: `Jumlah pembayaran kurang. Total: Rp ${grandTotal.toLocaleString()}, Diterima: Rp ${paidAmount.toLocaleString()}` },
        { status: 400 }
      );
    }

    const changeAmount = paidAmount - grandTotal;

    // 2. Generate unique Invoice Number (INV-YYYYMMDD-XXXX)
    const count = await prisma.transaction.count();
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const invoiceNumber = `INV-${dateStr}-${String(count + 1).padStart(4, "0")}`;

    // 3. Execute atomic transaction (Safe stock deduction & creation)
    const result = await prisma.$transaction(async (tx) => {
      // Deduct spareparts stock
      for (const part of partsToUpdate) {
        await tx.sparepart.update({
          where: { id: part.id },
          data: { stock: part.newStock },
        });
      }

      // If tied to a service order, create items and set status to LUNAS
      if (serviceOrderId) {
        // Upsert order items
        // Tanpa field items, daftar part pada tiket dibiarkan apa adanya
        if (parsed.data.items) {
          await tx.serviceOrderItem.deleteMany({ where: { serviceOrderId } });
        }
        for (const item of items) {
          const part = await tx.sparepart.findUnique({ where: { id: item.sparepartId } });
          if (part) {
            await tx.serviceOrderItem.create({
              data: {
                serviceOrderId,
                sparepartId: part.id,
                quantity: item.quantity,
                priceAtTime: part.sellPrice,
              },
            });
          }
        }

        await tx.serviceOrder.update({
          where: { id: serviceOrderId },
          data: {
            status: "LUNAS",
            serviceFee: totalService,
          },
        });
      }

      // Create Transaction record
      const newTransaction = await tx.transaction.create({
        data: {
          invoiceNumber,
          serviceOrderId: serviceOrderId || null,
          totalParts,
          totalService,
          subtotal,
          discount,
          tax,
          grandTotal,
          paidAmount,
          changeAmount,
          paymentMethod,
          cashierId: session.userId,
        },
        include: {
          cashier: { select: { id: true, name: true } },
          serviceOrder: {
            include: {
              items: { include: { sparepart: true } },
            },
          },
        },
      });

      return newTransaction;
    });

    await logSecurityEvent({
      event: "TRANSACTION_COMPLETED",
      details: `Transaksi ${invoiceNumber} senilai Rp ${grandTotal.toLocaleString()} berhasil diproses oleh ${session.username}`,
      userId: session.userId,
    });

    return NextResponse.json({ success: true, transaction: result }, { status: 201 });
  } catch (error) {
    console.error("Error processing transaction:", error);
    return NextResponse.json({ error: "Gagal memproses transaksi kasir." }, { status: 500 });
  }
}
