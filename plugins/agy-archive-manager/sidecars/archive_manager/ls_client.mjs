import { request } from 'node:http';

const BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
  109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515,
  526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

export function isBadPort(port) {
  return BAD_PORTS.has(Number(port));
}

export function loopbackFetch(urlStr, init = {}) {
  const url = new URL(urlStr);
  if (!isBadPort(url.port)) {
    return fetch(urlStr, init);
  }
  return new Promise((resolve, reject) => {
    const { signal } = init;
    const fail = (error) => reject(signal?.aborted ? signal.reason : new TypeError('fetch failed', { cause: error }));
    const req = request(url, { method: init.method || 'GET', headers: init.headers, signal }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && init.redirect === 'error') {
        res.destroy();
        return fail(new Error('unexpected redirect'));
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', fail);
      res.on('end', () => {
        const bodyBuf = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
        resolve(new Response(bodyBuf, { status, headers: res.headers }));
      });
    });
    req.on('error', fail);
    if (init.body) {
      req.end(init.body);
    } else {
      req.end();
    }
  });
}

export class LanguageServerClient {
  constructor(options = {}) {
    this.lsAddress = options.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
    this.csrfToken = options.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '';
  }

  async callRpc(serviceMethod, body = {}) {
    const url = `http://${this.lsAddress}/${serviceMethod}`;
    const headers = {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': this.csrfToken,
      'x-codeium-csrf-token': this.csrfToken,
    };

    const res = await loopbackFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const error = new Error(`RPC ${serviceMethod} failed with HTTP ${res.status}: ${errText}`);
      try { error.code = JSON.parse(errText)?.code; } catch {}
      throw error;
    }

    return await res.json();
  }

  async listAllConversations(includeArchived = true, requireComplete = false) {
    let all = [];
    let pageToken = '';
    const maxPages = 20;
    let pageCount = 0;

    do {
      pageCount++;
      const reqBody = {
        pageSize: 100,
        includeArchived: Boolean(includeArchived),
      };
      if (pageToken) {
        reqBody.pageToken = pageToken;
      }
      const data = await this.callRpc('product.v1.ConversationService/ListConversations', reqBody);
      if (requireComplete) {
        // An empty protobuf response may omit the repeated conversations field.
        if (!data || typeof data !== 'object' || Array.isArray(data) || data.error || data.code ||
            (!('conversations' in data) && Object.keys(data).some((key) => key !== 'nextPageToken')) ||
            ('conversations' in data && !Array.isArray(data.conversations)) ||
            ('nextPageToken' in data && typeof data.nextPageToken !== 'string')) {
          throw new Error('Invalid ListConversations response');
        }
      }
      const items = Array.isArray(data?.conversations) ? data.conversations : [];
      all.push(...items);
      pageToken = data?.nextPageToken || '';
    } while (pageToken && pageCount < maxPages);

    if (requireComplete && pageToken) throw new Error('Incomplete ListConversations response');
    return all;
  }

  async setArchived(conversationId, archived) {
    return await this.callRpc('product.v1.ConversationService/UpdateConversation', {
      conversationId,
      annotations: {
        archived: Boolean(archived),
      },
    });
  }

  async deleteConversation(conversationId) {
    return await this.callRpc('product.v1.ConversationService/DeleteConversation', {
      conversationId,
    });
  }
}
