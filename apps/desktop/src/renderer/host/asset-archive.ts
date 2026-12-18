import { desktopIdentity } from './account-client.js';
export async function transferArchive(
  kind: 'pet' | 'theme',
  path: string,
  body?: Uint8Array<ArrayBuffer> | string,
  expected?: string,
) {
  const native = window.webkit?.messageHandlers?.hh;
  const response = await fetch((native ? 'hh://app' : '') + '/hh-' + kind + '-archive/' + path, {
    method: 'POST',
    headers: {
      'content-type': typeof body === 'string' ? 'application/json' : 'application/zip',
      'x-hh-identity': desktopIdentity() ?? '',
      ...(expected === undefined
        ? {}
        : {
            [kind === 'pet' ? 'x-hh-pet-expected-digest' : 'x-hh-asset-expected-digest']: expected,
          }),
    },
    ...(body === undefined ? {} : { body }),
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string | { code?: string };
    };
    const code = typeof body.error === 'string' ? body.error : body.error?.code;
    if (code === 'unauthenticated' || code === 'identity_changed')
      window.dispatchEvent(new Event('hh-session-expired'));
    throw new Error(code || 'gateway_http_' + response.status);
  }
  return response;
}
