import { createClient } from '../../../lib/supabase/server';
import { PHOTOGRAPHERS, ASSISTANTS, SCHOOLS } from '../../../lib/scheduleDataArchive';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0' };
export async function GET() {
  const supabase = createClient();
  if (!supabase) return new Response(null, { status: 503, headers });
  const { data: user, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.user) return new Response(null, { status: 401, headers });
  const { data: allowed, error } = await supabase.rpc('scheduler_access_allowed');
  if (error || allowed !== true) return new Response(null, { status: 403, headers });
  // Preserve the existing legacy school name/IRM matching without exposing contacts,
  // notes or historical schedule records in public Next.js browser chunks.
  return Response.json({ photographers: PHOTOGRAPHERS, assistants: ASSISTANTS, schools: SCHOOLS.map(({name,irm}) => ({name,irm})) }, { headers });
}
