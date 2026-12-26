import crypto from 'node:crypto';
import { notFound } from 'next/navigation';
import { AdminAuthProvider } from '@/lib/state/adminAuth';
import AdminLoginPortal from '@/components/admin/AdminLoginPortal';

export const dynamic = 'force-dynamic';

function isValidPortalKey(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function SecretAdminPortalPage({
  params,
}: {
  params: Promise<{ accessKey: string }>;
}) {
  const { accessKey } = await params;
  const expectedKey = (process.env.ADMIN_PORTAL_KEY || '').trim();

  if (!expectedKey || !isValidPortalKey(accessKey || '', expectedKey)) {
    notFound();
  }

  return (
    <AdminAuthProvider>
      <AdminLoginPortal />
    </AdminAuthProvider>
  );
}
