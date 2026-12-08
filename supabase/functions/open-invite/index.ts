import "jsr:@supabase/functions-js/edge-runtime.d.ts";

Deno.serve((req) => {
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const i = parts.indexOf('invite');
  const j = parts.indexOf('join');

  let scheme = '';
  if (i >= 0 && parts[i + 1]) {
    scheme = `houseledger://invite/${encodeURIComponent(parts[i + 1])}`;
  } else if (j >= 0 || url.searchParams.get('code')) {
    const code = url.searchParams.get('code') || '';
    const key = url.searchParams.get('key') || url.searchParams.get('password') || '';
    scheme = `houseledger://join?code=${encodeURIComponent(code)}&key=${encodeURIComponent(key)}`;
  } else {
    return new Response('Missing invite information.', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  return Response.redirect(scheme, 302);
});
