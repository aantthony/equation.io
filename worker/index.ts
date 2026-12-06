import { GRAPH_CSP, WORKSHEET_CSP } from '../lib/csp.ts';
import { decodePayload } from '../lib/link.ts';
import { worksheetText } from '../lib/statements.ts';
import { handleDiscovery } from './discovery.ts';
import { handleMcp } from './mcp.ts';

/** The site's static card: share links unfurl with it. */
const SITE_OG = '/shots/hero.png';

const escapeAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Title and og:/twitter: pairs for a share link: the graph's equations as
 * text, over the static site card.
 *
 * Split out from handleShare so this is testable without the Workers
 * runtime (HTMLRewriter is a runtime global).
 */
export function shareMeta(equations: string[], payload: string, origin: string): { title: string; meta: string[][] } {
  const title = `${equations[0]}${equations.length > 1 ? ' …' : ''} — equation.io`;
  const description =
    equations.length > 1
      ? `Interactive graph of ${equations.length} equations: ${equations.join('; ')}`
      : 'Interactive graph — opens rendered in the browser, no account needed.';
  const meta: string[][] = [
    ['og:title', title],
    ['og:description', description],
    ['og:type', 'website'],
    ['og:url', `${origin}/g/${payload}`],
    ['og:image', `${origin}${SITE_OG}`],
    ['twitter:card', 'summary_large_image'],
    ['twitter:image', `${origin}${SITE_OG}`],
  ];
  return { title, meta };
}

/**
 * /g/<payload>: the share form of a graph link. Serves the app shell with
 * og:/twitter: meta tags injected so the link unfurls with the graph's title
 * (crawlers never see URL fragments, which is why this form exists). The web
 * app boots from the path and keeps the address bar on the canonical /g/ form.
 */
async function handleShare(request: Request, url: URL, env: Env): Promise<Response> {
  const payload = url.pathname.slice('/g/'.length);
  let equations: string[] = [];
  try {
    equations = decodePayload(payload);
  } catch {
    // Undecodable payload — serve the plain app.
  }
  const shell = withCsp(withCharset(await env.ASSETS.fetch(new Request(new URL('/', url), request))), GRAPH_CSP);
  if (!equations.length || !shell.headers.get('content-type')?.includes('text/html')) return shell;

  const { title, meta } = shareMeta(equations, payload, url.origin);
  return withMeta(shell, title, meta);
}

/** The shell with its og:/twitter: tags and title replaced by these. */
function withMeta(shell: Response, title: string, meta: string[][]): Response {
  const tags = meta
    .map(([p, c]) => `<meta ${p.startsWith('twitter:') ? 'name' : 'property'}="${p}" content="${escapeAttr(c)}">`)
    .join('\n  ');
  return (
    new HTMLRewriter()
      // The shell carries the homepage's own og:/twitter: tags; crawlers take
      // the first of each, so drop them and append the graph's.
      .on('meta[property^="og:"], meta[name^="twitter:"]', {
        element(el) {
          el.remove();
        },
      })
      .on('head', {
        element(el) {
          el.append(`${tags}\n  `, { html: true });
        },
      })
      .on('title', {
        element(el) {
          el.setInnerContent(title);
        },
      })
      .transform(shell)
  );
}

/**
 * Title and og:/twitter: pairs for a worksheet link: its first heading (or
 * first row) as the title, its first paragraph as the description.
 */
export function worksheetMeta(rows: string[], payload: string, origin: string): { title: string; meta: string[][] } {
  const heading = rows
    .find(r => /^#+\s/.test(r.trim()))
    ?.trim()
    .replace(/^#+\s*/, '');
  const prose = rows
    .find(r => worksheetText(r) === 'prose')
    ?.trim()
    .slice(1, -1);
  const title = `${heading || rows[0]} — equation.io worksheet`;
  const description = prose || 'Interactive worksheet — values, matrices and graphs that update as you edit.';
  const meta: string[][] = [
    ['og:title', title],
    ['og:description', description],
    ['og:type', 'website'],
    ['og:url', `${origin}/w/${payload}`],
    ['og:image', `${origin}${SITE_OG}`],
    ['twitter:card', 'summary_large_image'],
    ['twitter:image', `${origin}${SITE_OG}`],
  ];
  return { title, meta };
}

/**
 * /w/<payload>: the same rows as a graph link, read as a worksheet. Serves
 * the worksheet page (web/worksheet/) with the link's title, under a policy
 * that lets it frame the app for its figures.
 */
async function handleWorksheet(request: Request, url: URL, env: Env): Promise<Response> {
  const payload = url.pathname.startsWith('/w/') ? url.pathname.slice('/w/'.length) : '';
  let rows: string[] = [];
  try {
    rows = payload ? decodePayload(payload) : [];
  } catch {
    // Undecodable payload — serve the plain worksheet page.
  }
  const shell = withCsp(
    withCharset(await env.ASSETS.fetch(new Request(new URL('/worksheet/', url), request))),
    WORKSHEET_CSP,
  );
  if (!rows.length || !shell.headers.get('content-type')?.includes('text/html')) return shell;
  const { title, meta } = worksheetMeta(rows, payload, url.origin);
  return withMeta(shell, title, meta);
}

function handleApi(url: URL): Response {
  if (url.pathname === '/api/health') {
    return Response.json({ ok: true });
  }
  return Response.json({ error: 'not_found' }, { status: 404 });
}

// Static assets are served without a charset (cloudflare/workers-sdk#9599),
// so browsers decode text/* as windows-1252. Tag them as UTF-8.
function withCharset(response: Response): Response {
  const type = response.headers.get('content-type');
  if (!type || !type.startsWith('text/') || type.includes('charset=')) {
    return response;
  }
  const patched = new Response(response.body, response);
  patched.headers.set('content-type', `${type}; charset=utf-8`);
  return patched;
}

/** Replace the asset response's CSP with the route-specific policy. */
function withCsp(response: Response, policy: string): Response {
  const patched = new Response(response.body, response);
  patched.headers.set('Content-Security-Policy', policy);
  return patched;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const discovery = handleDiscovery(request, url);
    if (discovery) return discovery;
    if (url.pathname === '/mcp') {
      return handleMcp(request, url, env);
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleApi(url);
    }
    if (url.pathname.startsWith('/g/')) {
      return handleShare(request, url, env);
    }
    if (url.pathname === '/w' || url.pathname.startsWith('/w/')) {
      return handleWorksheet(request, url, env);
    }
    // The page's own path: worksheets live at /w/ (the fragment survives the
    // redirect). Only the page: its scripts and styles are served beside it in dev.
    if (['/worksheet', '/worksheet/', '/worksheet/index.html'].includes(url.pathname)) {
      return Response.redirect(new URL('/w/', url).toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
