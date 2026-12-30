/** Runs inside the page. Returns raw strings only; all clean-up happens in Node. */
export function readItems(elements, { fields, limit }) {
  return elements.slice(0, limit).map((element) => {
    const raw = {};
    for (const [name, field] of Object.entries(fields)) {
      if (field.from !== 'text' && field.from !== 'attribute') continue;
      const target = element.querySelector(field.selector);
      if (!target) raw[name] = null;
      else if (field.from === 'text') raw[name] = target.innerText;
      else {
        // First attribute with a real value, so lazy-loaded images do not yield their placeholder.
        raw[name] =
          field.attributes
            .map((attribute) => target.getAttribute(attribute))
            .find((value) => value?.trim() && !value.trim().startsWith('data:')) ?? null;
      }
    }
    return raw;
  });
}

const transforms = {
  lowercase: (value) => value.toLowerCase(),
  number: (value, { decimal }) => {
    const digits = value.match(/-?\d[\d.,]*/)?.[0];
    if (!digits) return null;
    const thousands = decimal === ',' ? /\./g : /,/g;
    const number = Number(digits.replace(thousands, '').replace(',', '.').replace(/\.$/, ''));
    return Number.isFinite(number) ? number : null;
  },
  match: (value, { pattern }) => {
    const found = value.match(new RegExp(pattern));
    return found ? (found[1] ?? found[0]) : null;
  },
  replace: (value, { pattern, with: replacement }) => value.replace(new RegExp(pattern, 'g'), replacement),
  largest_srcset: (value) => {
    // Candidates are separated by a comma and a space; URLs may contain bare commas.
    const candidates = value.split(/,\s+/).map((entry) => {
      const [url, size = '1x'] = entry.trim().split(/\s+/);
      return { url, size: Number.parseFloat(size) || 0 };
    });
    return candidates.reduce((best, entry) => (entry.size > best.size ? entry : best)).url || null;
  },
  absolute_url: (value, _options, pageUrl) => URL.parse(value, pageUrl)?.href ?? null,
};

export function applyTransforms(value, steps, pageUrl) {
  let result = typeof value === 'string' ? value.trim() : value;
  for (const step of steps) {
    if (result === null || result === undefined || result === '') return null;
    result = transforms[step.type](String(result), step, pageUrl);
  }
  return result === '' || result === undefined ? null : result;
}

/** Turns one raw item into its final shape and lists the required fields it lacks. */
export function buildItem(raw, fields, pageUrl) {
  const item = {};
  const missing = [];
  for (const [name, field] of Object.entries(fields)) {
    if (field.from === 'constant') {
      item[name] = field.value;
      continue;
    }
    const value = field.from === 'page_url' ? pageUrl : raw[name];
    item[name] = applyTransforms(value, field.transform, pageUrl);
    if (field.required && item[name] === null) missing.push(name);
  }
  return { item, missing };
}
