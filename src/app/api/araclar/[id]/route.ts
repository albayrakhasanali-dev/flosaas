import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getCurrentUser, buildWhereClause, isAdmin, canAssignLokasyon } from "@/lib/rbac";
import { enrichAracWithComputed } from "@/lib/utils";

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const parsedId = parseId(id);
  if (parsedId === null) return NextResponse.json({ error: "Gecersiz ID" }, { status: 400 });
  const rbacWhere = buildWhereClause(user);

  const arac = await prisma.t_Arac_Master.findFirst({
    where: { id: parsedId, ...rbacWhere },
    include: { durum: true, sirket: true, lokasyon: true },
  });

  if (!arac) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(enrichAracWithComputed(arac));
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const parsedId = parseId(id);
  if (parsedId === null) return NextResponse.json({ error: "Gecersiz ID" }, { status: 400 });
  const rbacWhere = buildWhereClause(user);

  const existing = await prisma.t_Arac_Master.findFirst({
    where: { id: parsedId, ...rbacWhere },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = await req.json();

  // RBAC: personel may edit vehicles in their lokasyon (scope checked above) but
  // cannot move a vehicle to a lokasyon they don't belong to. Admin: any lokasyon.
  if (body.lokasyonId !== undefined) {
    const newLokasyonId = body.lokasyonId ? Number(body.lokasyonId) : null;
    if (!canAssignLokasyon(user, newLokasyonId)) {
      return NextResponse.json(
        { error: "Bu lokasyona arac tasima yetkiniz yok." },
        { status: 403 }
      );
    }
  }

  const updateData: Record<string, unknown> = {
    durumId: body.durumId,
    sirketId: body.sirketId,
    lokasyonId: body.lokasyonId,
    mulkiyetTipi: body.mulkiyetTipi,
    markaModelTicariAdi: body.markaModelTicariAdi,
    kullanimSekli: body.kullanimSekli,
    modelYili: body.modelYili,
    ruhsatSeriNo: body.ruhsatSeriNo,
    sasiNo: body.sasiNo,
    motorNo: body.motorNo,
    guncelKmSaat: body.guncelKmSaat,
    zimmetMasrafMerkezi: body.zimmetMasrafMerkezi,
    uttsDurum: body.uttsDurum,
    seyirTakipCihazNo: body.seyirTakipCihazNo,
    hgsEtiketNo: body.hgsEtiketNo,
    otomatikVar: body.otomatikVar !== undefined ? body.otomatikVar : undefined,
    otomatikFirma: body.otomatikFirma,
    otomatikKod: body.otomatikKod,
    etiketSinifi: body.etiketSinifi !== undefined ? body.etiketSinifi : undefined,
    hgsKimeAit: body.hgsKimeAit,
    takograf: body.takograf,
    taahhutname: body.taahhutname,
    kabisVar: body.kabisVar !== undefined ? body.kabisVar : undefined,
    kabisSirket: body.kabisSirket,
    tescilTarihi: body.tescilTarihi ? new Date(body.tescilTarihi) : undefined,
    k1YetkiBelgesi: body.k1YetkiBelgesi !== undefined ? body.k1YetkiBelgesi : undefined,
    muayeneGerekli: body.muayeneGerekli !== undefined ? body.muayeneGerekli : undefined,
    sigortaGerekli: body.sigortaGerekli !== undefined ? body.sigortaGerekli : undefined,
    // muayeneBitisTarihi, sigortaBitisTarihi, kaskoBitisTarihi
    // are managed by Takip Modulleri (Muayene/Sigorta APIs) — not editable here
  };
  // Remove undefined values
  Object.keys(updateData).forEach((k) => updateData[k] === undefined && delete updateData[k]);

  const updated = await prisma.t_Arac_Master.update({
    where: { id: parsedId },
    data: updateData,
    include: { durum: true, sirket: true, lokasyon: true },
  });

  return NextResponse.json(enrichAracWithComputed(updated));
}

// PATCH: Araç Satış / Satış Geri Alma İşlemi
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Only admin can sell/unsell vehicles
  if (!isAdmin(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const parsedId = parseId(id);
  if (parsedId === null) return NextResponse.json({ error: "Gecersiz ID" }, { status: 400 });
  const body = await req.json();

  const rbacWhere = buildWhereClause(user);
  const existing = await prisma.t_Arac_Master.findFirst({
    where: { id: parsedId, ...rbacWhere },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Geri Al (undo sell) — revert to AKTİF, clear sale data
  if (body.action === "geri_al") {
    const aktifDurum = await prisma.t_Durum.findUnique({
      where: { durumAdi: "🟢 AKTİF" },
    });
    if (!aktifDurum) {
      return NextResponse.json({ error: "AKTİF durumu bulunamadi" }, { status: 500 });
    }

    const updated = await prisma.t_Arac_Master.update({
      where: { id: parsedId },
      data: {
        durumId: aktifDurum.id,
        satisTarihi: null,
        satisNotu: null,
      },
      include: { durum: true, sirket: true, lokasyon: true },
    });
    return NextResponse.json(enrichAracWithComputed(updated));
  }

  // Satış işlemi — mark as SATILDI
  const satildiDurum = await prisma.t_Durum.findUnique({
    where: { durumAdi: "🟣 SATILDI" },
  });
  if (!satildiDurum) {
    return NextResponse.json({ error: "SATILDI durumu bulunamadi" }, { status: 500 });
  }

  const satisTarihi = body.satisTarihi ? new Date(body.satisTarihi) : new Date();
  if (Number.isNaN(satisTarihi.getTime())) {
    return NextResponse.json({ error: "Gecersiz satisTarihi" }, { status: 400 });
  }

  const updated = await prisma.t_Arac_Master.update({
    where: { id: parsedId },
    data: {
      durumId: satildiDurum.id,
      satisTarihi,
      satisNotu: body.satisNotu || null,
    },
    include: { durum: true, sirket: true, lokasyon: true },
  });

  return NextResponse.json(enrichAracWithComputed(updated));
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isAdmin(user)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  const parsedId = parseId(id);
  if (parsedId === null) return NextResponse.json({ error: "Gecersiz ID" }, { status: 400 });

  await prisma.t_Arac_Master.delete({ where: { id: parsedId } });
  return NextResponse.json({ success: true });
}
