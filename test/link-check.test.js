import { describe, expect, test } from 'bun:test';
import { localRefs, missingLinks } from '../src/link-check.js';

describe('localRefs', () => {
  test('keeps local href and src paths, drops external, protocol-relative and anchors', () => {
    const html = `<link href="/assets/css/custom.css"><script src='/assets/js/main.js'></script>
      <a href="https://github.com/x">x</a><a href="//cdn.example/x.js">y</a><a href="#top">t</a><a href="/">home</a>
      <img src="/img/a.png?v=2#x">`;
    expect(localRefs(html).sort()).toEqual(['/assets/css/custom.css', '/assets/js/main.js', '/img/a.png'].sort());
  });
});

describe('missingLinks', () => {
  const files = new Set(['/assets/css/style.css', '/tools/index.html', '/site.webmanifest']);
  const exists = (p) => files.has(p);

  test('reports a referenced file the site does not have', () => {
    const html = '<link href="/assets/css/style.css"><link href="/assets/css/custom.css"><link href="/site.webmanifest">';
    expect(missingLinks(html, exists)).toEqual(['/assets/css/custom.css']);
  });

  test('a folder link is fine when the folder has an index.html', () => {
    expect(missingLinks('<a href="/tools/">t</a>', exists)).toEqual([]);
  });

  test('nothing missing when every link resolves', () => {
    expect(missingLinks('<a href="/">h</a><script src="/assets/css/style.css"></script>', exists)).toEqual([]);
  });
});
