import { createClient } from '../../../lib/supabase/server';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' };
export async function GET(request) {
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return new Response(null, { status: 400, headers });
  const supabase = createClient();
  if (!supabase) return new Response(null, { status: 503, headers });
  const { data: user, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.user) return new Response(null, { status: 401, headers });
  const { data: allowed, error: accessError } = await supabase.rpc('scheduler_access_allowed');
  if (accessError || allowed !== true) return new Response(null, { status: 403, headers });
  const { data: row, error } = await supabase.from('school_images').select('storage_path').eq('id', id).maybeSingle();
  if (error || !row?.storage_path) return new Response(null, { status: 404, headers });
  const { data: blob, error: downloadError } = await supabase.storage.from('school-reference-images').download(row.storage_path);
  if (downloadError || !blob) return new Response(null, { status: 404, headers });
  const mime = ['image/jpeg','image/png','image/webp'].includes(blob.type) ? blob.type : 'application/octet-stream';
  return new Response(blob, { headers: { ...headers, 'Content-Type': mime } });
}
