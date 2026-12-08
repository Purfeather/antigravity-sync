function matchesCompound(node, sel) {
  if (!node || node.nodeType !== 1) return false;
  let rest = sel.trim();
  if (!rest) return false;
  const tagM = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tagM) {
    if (node.tagName !== tagM[0].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  while (rest) {
    if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || node.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !node.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([^\]=*^$]+)(?:(\^?=)"([^"]*)")?\]/.exec(rest);
      if (!m) return false;
      const val = node.getAttribute(m[1]);
      if (m[2] === undefined) {
        if (!node.hasAttribute(m[1])) return false;
      } else if (m[2] === '^=') {
        if (!String(val || '').startsWith(m[3])) return false;
      } else if (val !== m[3]) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

export function matchesSelector(node, sel) {
  return sel.split(',').map((s) => s.trim()).filter(Boolean).some((chain) => {
    const tokens = chain.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    if (!matchesCompound(node, tokens[tokens.length - 1])) return false;
    let cur = node.parentElement;
    for (let i = tokens.length - 2; i >= 0; i--) {
      if (tokens[i] === '>') {
        i -= 1;
        if (i < 0 || !cur || !matchesCompound(cur, tokens[i])) return false;
        cur = cur.parentElement;
      } else {
        while (cur && !matchesCompound(cur, tokens[i])) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
    }
    return true;
  });
}

export function matchesSimple(n, s) {
  let rest = s.trim();
  const tm = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tm) {
    if (n.tagName !== tm[0].toUpperCase()) return false;
    rest = rest.slice(tm[0].length);
  }
  while (rest) {
    if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || n.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !n.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([^\]=]+)(?:="([^"]*)")?\]/.exec(rest);
      if (!m) return false;
      const ok = m[2] === undefined ? n.hasAttribute(m[1]) : n.getAttribute(m[1]) === m[2];
      if (!ok) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

export function matchesElement(node, selector) {
  return node?.nodeType === 1 && matchesSimple(node, selector);
}

function parseAttrs(str) {
  const out = {};
  const re = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(str))) out[m[1]] = m[2] ?? '';
  return out;
}

export function buildChildrenFromHtml(parent, htmlStr, makeEl) {
  parent.children.length = 0;
  const stack = [parent];
  const tokRe = /<\/([a-zA-Z0-9_-]+)>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let tok;
  while ((tok = tokRe.exec(htmlStr))) {
    if (tok[1]) {
      if (stack.length > 1) stack.pop();
    } else if (tok[2]) {
      const parsed = parseAttrs(tok[3] || '');
      const child = makeEl(tok[2], { className: parsed.class || '', attrs: parsed });
      stack[stack.length - 1].appendChild(child);
      if (!tok[4]) stack.push(child);
    } else if (tok[5]) {
      const cur = stack[stack.length - 1];
      const txt = tok[5].replace(/\s+/g, ' ');
      if (txt.trim()) cur._text += txt;
    }
  }
}
