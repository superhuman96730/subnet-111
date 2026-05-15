import { ApifyClient } from 'apify-client';
import logger from '#modules/logger/index.js';
import fs from 'fs';

async function runWithPlaywright(actorId, parameters) {
  const { chromium } = await import('playwright');

  const cookiesPath = 'GoogleMap_Cookies.json';
  let cookies = null;
  if (cookiesPath && fs.existsSync(cookiesPath)) {
    try {
      cookies = JSON.parse(fs.readFileSync(cookiesPath, 'utf-8'));
    } catch (err) {
      logger.warn('[PlaywrightScraper] Failed to parse cookies file:', err.message);
    }
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  if (cookies && Array.isArray(cookies)) {
    try { await context.addCookies(cookies); } catch (err) { logger.warn('[PlaywrightScraper] addCookies failed:', err.message); }
  }
  const page = await context.newPage();

  // Google Maps search actor
  if (actorId && actorId.toLowerCase().includes('google-maps-search')) {
    const searchTerm = Array.isArray(parameters?.searchTerms) ? parameters.searchTerms[0] : parameters?.searchTerms;
    if (!searchTerm) { await browser.close(); return []; }
    const url = `https://www.google.com/maps/search/${encodeURIComponent(searchTerm)}`;
    logger.info(`[PlaywrightScraper] Navigating to ${url}`);
    await page.goto(url, { timeout: 30000 });
    try { await page.waitForSelector('div[role="article"]', { timeout: 8000 }); } catch (e) {}
    const items = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('div[role="article"]'));
      return rows.map(row => {
        const title = row.querySelector('h3')?.textContent?.trim() || row.querySelector('div')?.textContent?.trim() || null;
        const a = row.querySelector('a[href]');
        const href = a ? a.getAttribute('href') : null;
        // try to extract reviews count from text snippets
        let reviewsCount = null;
        const rcText = Array.from(row.querySelectorAll('span, div')).map(n => n.textContent || '').find(t => /\d+\s+reviews?/i.test(t));
        if (rcText) {
          const m = rcText.match(/(\d+[\d,]*)/);
          if (m) reviewsCount = parseInt(m[1].replace(/,/g, ''), 10);
        }
        return { type: 'place', placeId: null, fid: null, title, rawHref: href, reviewsCount };
      });
    });
    await browser.close();
    logger.info(`[PlaywrightScraper] Returning ${items.length} search items`);
    return items;
  }

  // Google Maps reviews actor (placeFIDs param expected)
  if (actorId && actorId.toLowerCase().includes('google-maps-reviews') || Array.isArray(parameters?.placeFIDs)) {
    const fids = parameters.placeFIDs || [];
    const results = [];
    for (const fid of fids) {
      // Try place_id URL first
      const placeId = fid;
      const placeUrl = `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;
      try {
        await page.goto(placeUrl, { timeout: 30000 });
      } catch (err) {
        logger.warn('[PlaywrightScraper] Failed to open place page:', err.message);
      }

      // Try to click 'All reviews' button
      try {
        const btn = await page.$x("//button[contains(., 'All reviews') or contains(., 'See all reviews') or contains(., 'Reviews')]");
        if (btn && btn[0]) await btn[0].click();
      } catch (err) { /* ignore */ }

      // Wait for reviews list and scroll to load
      try { await page.waitForSelector('div[role="article"]', { timeout: 8000 }); } catch (e) {}
      let collected = [];
      for (let i = 0; i < 10 && collected.length < (parameters?.maxItems || 50); i++) {
        const batch = await page.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('div[role="article"]'));
          return nodes.map(n => {
            const authorEl = n.querySelector('.j1lvzw') || n.querySelector('.TSUbDb') || n.querySelector('a[href*="/maps/contrib"]');
            const author = authorEl ? authorEl.textContent.trim() : null;
            const authorAnchor = n.querySelector('a[href*="/maps/contrib"]') || n.querySelector('a[href*="/place/"]');
            const authorProfileUrl = authorAnchor ? authorAnchor.href : null;
            let authorId = null;
            if (authorProfileUrl) {
              const m = authorProfileUrl.match(/contrib\/(.+)$/) || authorProfileUrl.match(/user\/(.+)$/);
              if (m) authorId = m[1];
            }

            const avatarEl = n.querySelector('img');
            const authorAvatar = avatarEl ? (avatarEl.getAttribute('src') || avatarEl.getAttribute('data-src')) : null;

            const textEl = n.querySelector('span[jsname]') || n.querySelector('.Jtu6Td') || n.querySelector('div');
            const text = textEl ? textEl.innerText.trim() : (n.innerText || '').trim();

            const ratingEl = n.querySelector('span[aria-label*="Rated"]') || n.querySelector('span[role="img"][aria-label]');
            let rating = null;
            if (ratingEl && ratingEl.getAttribute) {
              const aria = ratingEl.getAttribute('aria-label') || '';
              const m = aria.match(/([0-9\.]+) out of 5/);
              if (m) rating = parseFloat(m[1]);
            }

            const date = n.querySelector('.dehysf')?.textContent?.trim() || n.querySelector('.rsqaWe')?.textContent?.trim() || null;
            const reviewId = n.getAttribute('data-review-id') || null;

            return { author, authorProfileUrl, authorId, authorAvatar, text, rating, date, reviewId };
          });
        });

        for (const it of batch) {
          if (!collected.find(c => c.text === it.text && c.author === it.author)) collected.push(it);
        }

        await page.evaluate(() => window.scrollBy(0, window.innerHeight));
        await page.waitForTimeout(700);
      }

      results.push(...collected.slice(0, parameters?.maxItems || 50));
    }
    await browser.close();
    logger.info(`[PlaywrightScraper] Returning ${results.length} reviews`);
    return results;
  }

  // Tweets / generic startUrls
  if (parameters?.startUrls) {
    const startUrls = parameters.startUrls;
    const res = [];
    for (const url of startUrls) {
      try {
        await page.goto(url, { timeout: 30000 });
        try { await page.waitForSelector('article', { timeout: 8000 }); } catch (e) {}
        const tweet = await page.evaluate(() => {
          const article = document.querySelector('article');
          if (!article) return { noResults: true };
          const textEl = article.querySelector('div[lang]');
          const text = textEl ? textEl.innerText.trim() : article.innerText.trim();
          const anchor = article.querySelector('a[href*="/status/"]');
          const uri = anchor ? anchor.href : location.href;
          const idMatch = uri.match(/status\/(\d+)/);
          const id = idMatch ? idMatch[1] : null;
          return { id, text, createdAt: null, author: { id: null, userName: null }, entities: { hashtags: [] } };
        });
        res.push(tweet);
      } catch (err) {
        logger.warn('[PlaywrightScraper] tweet fetch failed:', err.message);
        res.push({ noResults: true, url });
      }
    }
    await browser.close();
    logger.info(`[PlaywrightScraper] Returning ${res.length} tweet items`);
    return res;
  }

  await browser.close();
  throw new Error(`Playwright fallback not implemented for actor: ${actorId}`);
}

/**
 * Run any Apify actor and get the results
 * First it calls the actor with the parameters
 * Then it gets the results from the dataset
 *
 * @example
 * const results = await runActorAndGetResults('agents/google-maps-reviews', {
 *   placeFIDs: ['1234567890'],
 *   maxItems: 10,
 *   language: 'en',
 *   sort: 'newest'
 * });
 *
 * @param {string} actorId - The ID of the actor to run
 * @param {Object} parameters - The parameters to pass to the actor
 * @returns {Promise<Object>} - The results of the actor run
 */
async function runActorAndGetResults(actorId, parameters) {
  // If USE_PLAYWRIGHT=true prefer Playwright scraping
  if (process.env.USE_PLAYWRIGHT === 'true') {
    logger.info('[Apify] USE_PLAYWRIGHT enabled — using Playwright fallback');
    return await runWithPlaywright(actorId, parameters);
  }

  // If APIFY_TOKEN is set, use Apify API
  if (process.env.APIFY_TOKEN) {
    const apifyClient = new ApifyClient({ token: process.env.APIFY_TOKEN });
    const run = await apifyClient.actor(actorId).call(parameters);
    const { items } = await apifyClient.dataset(run.defaultDatasetId).listItems();
    logger.info(`Successfully fetched ${items.length} items via Apify`);
    return items;
  }

  throw new Error('APIFY_TOKEN not configured (or enable USE_PLAYWRIGHT=true)');
}

export default {
  runActorAndGetResults
};
