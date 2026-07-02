import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getCurrentUser, buildWhereClause, isAdmin, canAssignLokasyon } from "@/lib/rbac";
import { enrichAracWithComputed } from "@/lib/utils";

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const filter = searchParams.get("filter");
  const search = searchParams.get("search");
  const page = parseInt(searchParams.get("page") || "1");

  // Limit cap: 200 for normal pagination, 5000 for admin-driven full-export.
  // Anyone trying to abuse this with limit=999999 gets clamped.
  const rawLimit = parseInt(searchParams.get("limit") || "50");
  const isFullExport = isAdmin(user) && rawLimit > 200 && rawLimit <= 5000;
  const limit = !Number.isFinite(rawLimit) || rawLimit <= 0
    ? 50
    : isFullExport
    ? rawLimit
    : Math.min(rawLimit, 200);

  // Advanced filters
  const lokasyonId = searchParams.get("lokasyonId");
  const sirketId = searchParams.get("sirketId");
  const durumId = searchParams.get("durumId");
  const kullanimSekli = searchParams.get("kullanimSekli");
  const mulkiyetTipi = searchParams.get("mulkiyetTipi");
  const uttsDurumFilter = searchParams.get("uttsDurum");

  const rbacWhere = buildWhereClause(user);
  let filterWhere: Record<string, unknown> = {};

  switch (filter) {
    case "aktif":
      filterWhere = { durum: { durumAdi: "🟢 AKTİF" } };
      break;
    case "pasif":
      filterWhere = { durum: { durumAdi: { in: ["⚫ YATAN", "🟡 BAKIMDA"] } } };
      break;
    case "hukuki":
      filterWhere = { durum: { durumAdi: "🔴 HUKUKİ" } };
      break;
    case "utts_eksik":
      filterWhere = { uttsDurum: "Eksik", durum: { durumAdi: { notIn: ["🟣 SATILDI", "🟠 TRAFİKTEN ÇEKME"] } } };
      break;
    case "satildi":
      filterWhere = { durum: { durumAdi: "🟣 SATILDI" } };
      break;
    case "trafikten_cekilen":
      filterWhere = { durum: { durumAdi: "🟠 TRAFİKTEN ÇEKME" } };
      break;
    default:
      // "all" filter: exclude SATILDI and TRAFİKTEN ÇEKME from the main list,
      // but only when the user has not explicitly picked a durum in the advanced filter.
      if ((!filter || filter === "all") && !durumId) {
        filterWhere = { durum: { durumAdi: { notIn: ["🟣 SATILDI", "🟠 TRAFİKTEN ÇEKME"] } } };
      }
      break;
  }

  // Build advanced filter conditions
  const advancedFilters: Record<string, unknown>[] = [];
  if (lokasyonId) advancedFilters.push({ lokasyonId: parseInt(lokasyonId) });
  if (sirketId) advancedFilters.push({ sirketId: parseInt(sirketId) });
  if (durumId) advancedFilters.push({ durumId: parseInt(durumId) });
  if (kullanimSekli) advancedFilters.push({ kullanimSekli });
  if (mulkiyetTipi) advancedFilters.push({ mulkiyetTipi });
  if (uttsDurumFilter) advancedFilters.push({ uttsDurum: uttsDurumFilter });

  let searchWhere: Record<string, unknown> = {};
  if (search) {
    searchWhere = {
      OR: [
        { plaka: { contains: search, mode: "insensitive" } },
        { markaModelTicariAdi: { contains: search, mode: "insensitive" } },
        { aracKimligi: { contains: search, mode: "insensitive" } },
      ],
    };
  }

  const where = { AND: [rbacWhere, filterWhere, searchWhere, ...advancedFilters] };

  const [araclar, total] = await Promise.all([
    prisma.t_Arac_Master.findMany({
      where,
      include: { durum: true, sirket: true, lokasyon: true },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { plaka: "asc" },
    }),
    prisma.t_Arac_Master.count({ where }),
  ]);

  const enriched = araclar.map((a) => enrichAracWithComputed(a));

  return NextResponse.json({
    data: enriched,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json();

  // RBAC: personel may create a vehicle only within one of their own lokasyonlar.
  const lokasyonId = body.lokasyonId ? Number(body.lokasyonId) : null;
  if (!canAssignLokasyon(user, lokasyonId)) {
    return NextResponse.json(
      { error: "Bu lokasyona arac ekleme yetkiniz yok. Lutfen kendi lokasyonunuzu secin." },
      { status: 403 }
    );
  }

  const arac = await prisma.t_Arac_Master.create({
    data: {
      plaka: body.plaka,
      durumId: body.durumId,
      sirketId: body.sirketId,
      lokasyonId: body.lokasyonId,
      mulkiyetTipi: body.mulkiyetTipi,
      markaModelTicariAdi: body.markaModelTicariAdi,
      kullanimSekli: body.kullanimSekli,
      modelYili: body.modelYili,
      sasiNo: body.sasiNo,
      motorNo: body.motorNo,
      guncelKmSaat: body.guncelKmSaat,
      zimmetMasrafMerkezi: body.zimmetMasrafMerkezi,
      uttsDurum: body.uttsDurum,
      seyirTakipCihazNo: body.seyirTakipCihazNo,
      hgsEtiketNo: body.hgsEtiketNo,
      otomatikVar: body.otomatikVar || false,
      otomatikFirma: body.otomatikFirma || null,
      otomatikKod: body.otomatikKod || null,
      etiketSinifi: body.etiketSinifi ? Number(body.etiketSinifi) : null,
      hgsKimeAit: body.hgsKimeAit || null,
      takograf: body.takograf || null,
      taahhutname: body.taahhutname || null,
      kabisVar: body.kabisVar || false,
      kabisSirket: body.kabisSirket || null,
      tescilTarihi: body.tescilTarihi ? new Date(body.tescilTarihi) : null,
      muayeneBitisTarihi: body.muayeneBitisTarihi ? new Date(body.muayeneBitisTarihi) : null,
      sigortaBitisTarihi: body.sigortaBitisTarihi ? new Date(body.sigortaBitisTarihi) : null,
      kaskoBitisTarihi: body.kaskoBitisTarihi ? new Date(body.kaskoBitisTarihi) : null,
    },
    include: { durum: true, sirket: true, lokasyon: true },
  });

  return NextResponse.json(enrichAracWithComputed(arac), { status: 201 });
}
