import { Elysia, t } from 'elysia';
import {
  auth,
  createAdminSupabaseClient,
  createUserSupabaseClient,
  getAccessTokenFromHeaders,
  getUserFromHeaders
} from './auth';

// Tipe Data Izin Ziarah

interface PermitRow {
  id: string;
  user_id: string;
  title: string;
  schedule_date: string;
  time_slot: string;
  status: 'PENDING' | 'ACTIVE' | 'USED' | 'CANCELED';
  qr_token: string;
  created_at: string;
}

const toPermit = (permit: PermitRow) => ({
  id: permit.id,
  userId: permit.user_id,
  title: permit.title,
  scheduleDate: permit.schedule_date,
  timeSlot: permit.time_slot,
  status: permit.status,
  qrToken: permit.qr_token
});

const staffAccount = {
  id: 'STF-001',
  name: 'Petugas Nusuk',
  username: 'petugas',
  password: 'petugas123'
} as const;

const activeStaffSessions = new Set<string>();

const getStaffHeaders = (headers: Record<string, string | undefined>) => {
  const session = headers['x-staff-session'];
  return session && activeStaffSessions.has(session);
};

export const app = new Elysia()
  .onRequest(({ set }) => {
    set.headers['Access-Control-Allow-Origin'] = '*';
    set.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, x-staff-session';
    set.headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  })
  .options('*', ({ set }) => {
    set.status = 204;
    set.headers['Access-Control-Allow-Origin'] = '*';
    set.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, x-staff-session';
    set.headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    return '';
  })
  .get('/', ({ set, request }) => {
    set.headers['Access-Control-Allow-Origin'] = '*';
    set.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate';
    set.headers['Pragma'] = 'no-cache';
    set.headers['Expires'] = '0';
    return Bun.file('public/index.html');
  })

  .group('/api/v1', (app) =>
    app
      // --- 1. ENDPOINT AUTHENTICATION ---
      .post(
        '/auth/staff/login',
        ({ body, set }) => {
          const username = body.username.trim().toLowerCase();
          if (username !== staffAccount.username || body.password !== staffAccount.password) {
            set.status = 401;
            return { success: false, message: 'Username atau password petugas salah.' };
          }
          const session = `STF-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          activeStaffSessions.add(session);
          return {
            success: true,
            message: 'Login petugas berhasil.',
            data: { id: staffAccount.id, name: staffAccount.name, username: staffAccount.username, session }
          };
        },
        { body: t.Object({ username: t.String(), password: t.String() }) }
      )

      // --- 2. ENDPOINT PERMITS ---
      .get('/permits', async ({ headers, set }) => {
        const user = await getUserFromHeaders(headers);
        if (!user) {
          set.status = 401;
          return { success: false, message: 'Silakan login untuk melihat izin.' };
        }
        const accessToken = getAccessTokenFromHeaders(headers)!;
        const db = createUserSupabaseClient(accessToken);
        const { data, error } = await db
          .from('permits')
          .select('*')
          .order('created_at', { ascending: false });
        if (error) {
          set.status = 500;
          return { success: false, message: error.message };
        }

        return {
          success: true,
          message: 'Daftar izin ziarah berhasil diambil',
          data: data.map((permit) => toPermit(permit as PermitRow))
        };
      })

      .get('/staff/permits', async ({ headers, set }) => {
        if (!getStaffHeaders(headers)) {
          set.status = 401;
          return { success: false, message: 'Akses petugas diperlukan.' };
        }
        const db = createAdminSupabaseClient();
        if (!db) {
          set.status = 503;
          return { success: false, message: 'SUPABASE_SECRET_KEY belum dikonfigurasi untuk akses petugas.' };
        }
        const { data: permits, error } = await db
          .from('permits')
          .select('*')
          .order('created_at', { ascending: false });
        if (error) {
          set.status = 500;
          return { success: false, message: error.message };
        }
        const data = await Promise.all(permits.map(async (permit) => {
          const { data: result } = await db.auth.admin.getUserById(permit.user_id);
          const metadata = result.user?.user_metadata ?? {};
          return {
            ...toPermit(permit as PermitRow),
            holderName: metadata.fullName || result.user?.email || 'Jamaah tidak diketahui',
            passportNumber: metadata.passportNumber || '-'
          };
        }));
        return {
          success: true,
          data
        };
      })

      .post(
        '/permits/:id/approve',
        async ({ params, headers, set }) => {
          if (!getStaffHeaders(headers)) {
            set.status = 401;
            return { success: false, message: 'Akses petugas diperlukan.' };
          }
          const db = createAdminSupabaseClient();
          if (!db) {
            set.status = 503;
            return { success: false, message: 'SUPABASE_SECRET_KEY belum dikonfigurasi untuk akses petugas.' };
          }
          const { data: permit, error } = await db
            .from('permits')
            .select('*')
            .eq('id', params.id)
            .maybeSingle();
          if (error) {
            set.status = 500;
            return { success: false, message: error.message };
          }
          if (!permit) {
            set.status = 404;
            return { success: false, message: 'Izin tidak ditemukan.' };
          }
          if (permit.status !== 'PENDING') {
            set.status = 400;
            return { success: false, message: 'Izin belum berstatus menunggu persetujuan.' };
          }

          const { data: updatedPermit, error: updateError } = await db
            .from('permits')
            .update({ status: 'ACTIVE' })
            .eq('id', params.id)
            .eq('status', 'PENDING')
            .select('*')
            .maybeSingle();
          if (updateError || !updatedPermit) {
            set.status = 409;
            return { success: false, message: updateError?.message || 'Status izin sudah berubah.' };
          }
          return {
            success: true,
            message: 'Izin disetujui dan QR sudah dapat digunakan.',
            data: toPermit(updatedPermit as PermitRow)
          };
        }
      )

      .post(
        '/permits/verify',
        async ({ body, headers, set }) => {
          if (!getStaffHeaders(headers)) {
            set.status = 401;
            return { success: false, valid: false, message: 'Akses petugas diperlukan.' };
          }
          const db = createAdminSupabaseClient();
          if (!db) {
            set.status = 503;
            return { success: false, valid: false, message: 'SUPABASE_SECRET_KEY belum dikonfigurasi untuk akses petugas.' };
          }
          const { data: permit, error } = await db
            .from('permits')
            .select('*')
            .eq('qr_token', body.qrToken)
            .maybeSingle();
          if (error) {
            set.status = 500;
            return { success: false, valid: false, message: error.message };
          }
          if (!permit) {
            set.status = 404;
            return { success: false, valid: false, message: 'QR tidak dikenali.' };
          }
          if (permit.status === 'CANCELED') {
            set.status = 400;
            return { success: false, valid: false, message: 'Izin telah dibatalkan.', data: toPermit(permit as PermitRow) };
          }
          if (permit.status === 'USED') {
            set.status = 400;
            return { success: false, valid: false, message: 'QR sudah digunakan.', data: toPermit(permit as PermitRow) };
          }
          if (permit.status === 'PENDING') {
            set.status = 400;
            return { success: false, valid: false, message: 'Izin masih menunggu persetujuan.', data: toPermit(permit as PermitRow) };
          }
          if (permit.schedule_date !== new Date().toISOString().slice(0, 10)) {
            set.status = 400;
            return { success: false, valid: false, message: 'QR tidak berlaku pada tanggal ini.', data: toPermit(permit as PermitRow) };
          }

          return { success: true, valid: true, message: 'QR valid dan dapat diperiksa.', data: toPermit(permit as PermitRow) };
        },
        { body: t.Object({ qrToken: t.String() }) }
      )

      .post(
        '/permits/:id/use',
        async ({ params, headers, set }) => {
          if (!getStaffHeaders(headers)) {
            set.status = 401;
            return { success: false, message: 'Akses petugas diperlukan.' };
          }
          const db = createAdminSupabaseClient();
          if (!db) {
            set.status = 503;
            return { success: false, message: 'SUPABASE_SECRET_KEY belum dikonfigurasi untuk akses petugas.' };
          }
          const { data: permit, error } = await db
            .from('permits')
            .select('*')
            .eq('id', params.id)
            .maybeSingle();
          if (error) {
            set.status = 500;
            return { success: false, message: error.message };
          }
          if (!permit) {
            set.status = 404;
            return { success: false, message: 'Izin tidak ditemukan.' };
          }
          if (permit.status !== 'ACTIVE') {
            set.status = 400;
            return { success: false, message: 'Izin tidak sedang aktif.' };
          }
          const { data: usedPermit, error: updateError } = await db
            .from('permits')
            .update({ status: 'USED' })
            .eq('id', params.id)
            .eq('status', 'ACTIVE')
            .select('*')
            .maybeSingle();
          if (updateError || !usedPermit) {
            set.status = 409;
            return { success: false, message: updateError?.message || 'Status izin sudah berubah.' };
          }
          return { success: true, message: 'Masuk jamaah berhasil dicatat.', data: toPermit(usedPermit as PermitRow) };
        }
      )

      .post(
        '/permits/:id/cancel',
        async ({ params, headers, set }) => {
          const user = await getUserFromHeaders(headers);
          if (!user) {
            set.status = 401;
            return { success: false, message: 'Silakan login untuk membatalkan izin.' };
          }
          const accessToken = getAccessTokenFromHeaders(headers)!;
          const db = createUserSupabaseClient(accessToken);
          const { data: permit, error } = await db
            .from('permits')
            .update({ status: 'CANCELED' })
            .eq('id', params.id)
            .in('status', ['ACTIVE', 'PENDING'])
            .select('*')
            .maybeSingle();
          if (error) {
            set.status = 500;
            return { success: false, message: error.message };
          }
          if (!permit) {
            set.status = 404;
            return { success: false, message: 'Izin tidak ditemukan atau tidak dapat dibatalkan.' };
          }

          return { success: true, message: 'Izin berhasil dibatalkan.', data: toPermit(permit as PermitRow) };
        }
      )

      .post(
        '/permits',
        async ({ body, headers, set }) => {
          const user = await getUserFromHeaders(headers);
          if (!user) {
            set.status = 401;
            return { success: false, message: 'Silakan login untuk mengajukan izin.' };
          }
          const { title, scheduleDate, timeSlot } = body;
          const today = new Date().toISOString().slice(0, 10);
          if (!title.trim() || !scheduleDate || !timeSlot.trim()) {
            set.status = 400;
            return { success: false, message: 'Lengkapi layanan, tanggal, dan slot waktu.' };
          }
          if (scheduleDate < today) {
            set.status = 400;
            return { success: false, message: 'Tanggal izin tidak boleh di masa lalu.' };
          }

          const accessToken = getAccessTokenFromHeaders(headers)!;
          const db = createUserSupabaseClient(accessToken);
          const { data: permit, error } = await db
            .from('permits')
            .insert({
              title,
              schedule_date: scheduleDate,
              time_slot: timeSlot
            })
            .select('*')
            .single();
          if (error) {
            set.status = 400;
            return { success: false, message: error.message };
          }
          set.status = 201;

          return {
            success: true,
            message: 'Izin ziarah berhasil diterbitkan!',
            data: toPermit(permit as PermitRow)
          };
        },
        {
          body: t.Object({
            title: t.String(),
            scheduleDate: t.String(),
            timeSlot: t.String()
          })
        }
      )
  )

  .use(auth)
  .listen(3000);

console.log('🚀 Server Nusuk API Engine berjalan di http://localhost:3000');