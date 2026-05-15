#!/usr/bin/env node
// Simple helper to convert exported Chrome cookie JSON (from extensions) to Playwright format
// Usage: node scripts/convert_cookies_to_playwright.js input.json output.json
import fs from 'fs';
import path from 'path';

const input = process.argv[2] || 'chrome_cookies_export.json';
const output = process.argv[3] || 'chrome_cookies_playwright.json';

function normalizeCookie(c) {
  return {
    name: c.name || c.cookie || c.key || '',
    value: c.value || c.value || c.val || '',
    domain: c.domain || c.host || '',
    path: c.path || '/',
    expires: c.expires ? Number(c.expires) : -1,
    httpOnly: !!c.httpOnly,
    secure: !!c.secure,
    sameSite: c.sameSite || c.same_site || 'Lax'
  };
}

try {
  const raw = fs.readFileSync(path.resolve(input), 'utf-8');
  const parsed = JSON.parse(raw);
  const arr = Array.isArray(parsed) ? parsed : (parsed.cookies || parsed.value || []);
  const out = arr.map(normalizeCookie);
  fs.writeFileSync(path.resolve(output), JSON.stringify(out, null, 2), 'utf-8');
  console.log(`Converted ${arr.length} cookies -> ${output}`);
} catch (err) {
  console.error('Failed to convert cookies:', err.message);
  process.exitCode = 1;
}
