import { getServerSession } from "next-auth";
import { authOptions } from "./auth-options";
import prisma from "./prisma";

export type UserRole = "admin" | "personel";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  lokasyonIds: number[];
  sirketId: number | null;
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return null;
  return session.user as unknown as SessionUser;
}

export function buildWhereClause(user: SessionUser): Record<string, unknown> {
  if (user.role === "admin") return {};
  // Personel: filter by assigned locations
  const ids = user.lokasyonIds || [];
  if (ids.length === 0) return { id: -1 }; // no locations = no access
  return { lokasyonId: { in: ids } };
}

export function isAdmin(user: SessionUser): boolean {
  return user.role === "admin";
}

/**
 * Yetki modeli:
 * - admin: her sey (ekle/duzenle/sil, tum lokasyonlar, yonetim ekranlari).
 * - personel: kendi atandigi lokasyon(lar) kapsamindaki TUM veri modullerinde
 *   (muayene, sigorta, ceza, yapilacak, arac, belge) kayit EKLEYIP DUZENLEYEBILIR;
 *   ancak hicbir kaydi SILEMEZ ve yonetim ekranlarina (kullanici/lokasyon/sirket/
 *   mail ayarlari + arac satis/geri alma) erisemez.
 *
 * Ekleme/duzenleme icin kapsam kontrolu findAccessibleVehicle / buildWhereClause
 * (arac uzerinden) ile yapilir. Silme her modulde admin'e ozeldir; DELETE
 * handler'lari dogrudan isAdmin(user) ile korunur.
 *
 * Personel bir araci yalnizca kendi lokasyonlarindan birine yerlestirebilir veya
 * tasiyabilir; admin herhangi bir lokasyonu (veya bos) atayabilir.
 */
export function canAssignLokasyon(user: SessionUser, lokasyonId: number | null | undefined): boolean {
  if (user.role === "admin") return true;
  if (lokasyonId == null) return false;
  return (user.lokasyonIds || []).includes(lokasyonId);
}

/**
 * Returns the vehicle if the user is allowed to access it (admin: any;
 * personel: only vehicles in their assigned lokasyon). Use this before
 * creating any child record (muayene, sigorta, ceza, belge, yapilacak)
 * tied to a vehicle.
 */
export async function findAccessibleVehicle(
  user: SessionUser,
  aracId: number
): Promise<{ id: number } | null> {
  if (!Number.isInteger(aracId) || aracId <= 0) return null;
  return prisma.t_Arac_Master.findFirst({
    where: { id: aracId, ...buildWhereClause(user) },
    select: { id: true },
  });
}
