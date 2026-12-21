// The two Cloudflare addresses the free tunnel needs (a test points them at itself).
const TEST = process.env.BRIDGE_TEST_CLOUD;
export const TUNNEL_API = TEST ? `${TEST}/tunnel` : 'https://api.trycloudflare.com/tunnel';

// Does this name exist on the internet? true, false, or null when that can't be told (offline). Asked over HTTPS, not
// through this computer's own lookup, which remembers a "no such name" for minutes.
export async function nameExists(host) {
  try {
    const r = await (await fetch(`${TEST || 'https://cloudflare-dns.com'}/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) })).json();
    return r.Status === 3 ? false : r.Status === 0 ? !!r.Answer?.length : null;
  } catch { return null; }
}
