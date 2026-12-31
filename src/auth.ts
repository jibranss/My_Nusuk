import { createClient } from '@supabase/supabase-js';
import { Elysia, t } from 'elysia';

const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured.');
}

const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: { persistSession: false }
});

export function getAccessTokenFromHeaders(headers: Record<string, string | undefined>) {
  return headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
}

export function createUserSupabaseClient(accessToken: string) {
  return createClient(supabaseUrl!, supabasePublishableKey!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } }
  });
}

export function createAdminSupabaseClient() {
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!secretKey || secretKey.startsWith('http://') || secretKey.startsWith('https://')) return null;

  return createClient(supabaseUrl!, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

const registerBody = t.Object({
  email: t.String({ minLength: 3, maxLength: 254 }),
  password: t.String({ minLength: 6, maxLength: 128 }),
  fullName: t.String({ minLength: 3, maxLength: 100 }),
  passportNumber: t.String({ minLength: 3, maxLength: 30 })
});

const loginBody = t.Object({
  email: t.String({ minLength: 3, maxLength: 254 }),
  password: t.String({ minLength: 6, maxLength: 128 })
});

export const auth = new Elysia({ prefix: '/auth' })
  .post(
    '/register',
    async ({ body, status }) => {
      const email = body.email.trim().toLowerCase();
      const fullName = body.fullName.trim();
      const passportNumber = body.passportNumber.trim();

      if (!email.includes('@') || !email.includes('.')) {
        return status(400, { message: 'Format email tidak valid.' });
      }
      if (fullName.length < 3) {
        return status(400, { message: 'Nama lengkap minimal 3 karakter.' });
      }
      if (passportNumber.length < 3) {
        return status(400, { message: 'Nomor paspor/NIK belum valid.' });
      }
      if (body.password.length < 6) {
        return status(400, { message: 'Password minimal 6 karakter.' });
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password: body.password,
        options: {
          data: {
            fullName,
            passportNumber
          }
        }
      });
      if (error) return status(400, { message: error.message });
      return {
        user: data.user,
        token: data.session?.access_token ?? null,
        needsEmailConfirmation: !data.session
      };
    },
    { body: registerBody }
  )
  .post(
    '/login',
    async ({ body, status }) => {
      const email = body.email.trim().toLowerCase();
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password: body.password
      });
      if (error) return status(401, { message: 'Email atau password salah.' });
      if (!data.session?.access_token) {
        return status(401, { message: 'Akun belum dapat digunakan. Konfirmasi email jika diminta.' });
      }
      return { user: data.user, token: data.session.access_token };
    },
    { body: loginBody }
  );

export async function getUserFromHeaders(headers: Record<string, string | undefined>) {
  const accessToken = getAccessTokenFromHeaders(headers);
  if (!accessToken) return null;

  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error || !data.user) return null;

  const metadata = data.user.user_metadata;
  return {
    id: data.user.id,
    fullName: typeof metadata.fullName === 'string' ? metadata.fullName : data.user.email ?? 'Jamaah',
    email: data.user.email ?? '',
    passportNumber: typeof metadata.passportNumber === 'string' ? metadata.passportNumber : '-',
    nationality: typeof metadata.nationality === 'string' ? metadata.nationality : 'Indonesia'
  };
}
