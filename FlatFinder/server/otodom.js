import * as cheerio from 'cheerio';

const CITY_MAP = {
  warszawa: 'warszawa',
  krakow: 'krakow',
  wroclaw: 'wroclaw',
  poznan: 'poznan',
  gdansk: 'gdansk',
  gdynia: 'gdynia',
  szczecin: 'szczecin',
  katowice: 'katowice',
  lublin: 'lublin',
  bialystok: 'bialystok',
  lodz: 'lodz',
};

function buildUrl({ city, priceMin, priceMax, type }) {
  const citySlug = CITY_MAP[city];
  const params = new URLSearchParams();
  // Always enforce RENT (wynajem)
  if (priceMin) params.append('priceMin', String(priceMin));
  if (priceMax) params.append('priceMax', String(priceMax));
  // Type mapping: studio/kawalerka = 1 room, room = pokoj, apartment = mieszkanie
  let base = '/pl/oferty/wynajem/mieszkanie';
  if (type === 'room') {
    base = '/pl/oferty/wynajem/pokoj';
  } else if (type === 'studio') {
    // Studio/kawalerka = one room apartment
    params.append('roomsNumber', 'ONE');
  }
  const path = citySlug ? `${base}/${citySlug}` : base;
  const fullUrl = `https://www.otodom.pl${path}?${params.toString()}`;
  console.log('[Otodom] Fetching:', fullUrl);
  return fullUrl;
}

function pickImage(obj) {
  return (
    obj?.images?.[0]?.medium ||
    obj?.images?.[0]?.large ||
    obj?.images?.[0]?.small ||
    obj?.photos?.[0]?.medium ||
    obj?.photos?.[0]?.large ||
    obj?.photos?.[0]?.thumbnail ||
    ''
  );
}

function coerceNumber(n) {
  if (typeof n === 'number') return n;
  if (typeof n === 'string') return parseInt(n.replace(/\s+/g, ''), 10) || undefined;
  return undefined;
}

// Check if URL points to a specific offer (not a listing page)
function isSpecificOffer(url) {
  if (!url || typeof url !== 'string') return false;
  
  // Explicitly reject listing/search pages by path patterns
  const listingPatterns = [
    /\/wyniki\//,                          // /wyniki/ - search results page
    /\/pl\/wyniki\//,                      // /pl/wyniki/ - search results page
    /\/oferty\/wynajem\/[^\/]+\/[a-z]+$/,  // ends with city name only (like /warszawa)
    /\/oferty\/wynajem\/[^\/]+\?/,         // has query params after city
    /\/oferty\/wynajem\/[^\/]+\/[a-z]+\?/, // city name with query params
    /\/cala-polska/,                       // "whole Poland" - listing page
    /\/[^\/]+\/cala-polska/,               // any path with "cala-polska"
  ];
  
  if (listingPatterns.some(pattern => pattern.test(url))) {
    return false;
  }
  
  // Skip if URL is clearly a listing/search page (has query params like priceMin, priceMax, etc.)
  const listingParams = ['priceMin', 'priceMax', 'roomsNumber', 'areaMin', 'areaMax', 'page'];
  if (listingParams.some(param => url.includes(`${param}=`))) {
    // But allow if it also has a specific offer ID
    if (!url.match(/\/\d{6,}/)) return false;
  }
  
  // Specific offer URLs contain an ID (numeric, usually 6+ digits) at the end
  // Examples: 
  //   /pl/oferty/wynajem/mieszkanie/warszawa/12345678
  //   /pl/oferty/wynajem/mieszkanie/12345678
  //   /oferta/mieszkanie-warszawa-12345678.html
  //   /oferta/12345678
  const patterns = [
    /\/oferty\/[^\/]+\/\d{6,}$/,           // ends with /oferty/.../12345678 (6+ digits)
    /\/oferty\/wynajem\/[^\/]+\/\d{6,}$/,  // /oferty/wynajem/mieszkanie/12345678
    /\/oferta\/[^\/]+-\d{6,}/,             // contains /oferta/...-12345678
    /\/oferta\/\d{6,}/,                    // /oferta/12345678
    /\/\d{6,}\/?$/,                        // ends with /12345678 (6+ digits)
    /\/\d{6,}\.html$/,                     // ends with /12345678.html
  ];
  
  const isSpecific = patterns.some(pattern => pattern.test(url));
  
  return isSpecific;
}

function mapOffer(o, fallbackCity, type) {
  // Extract URL from various possible fields - prioritize original URL
  let slug = o?.slug || o?.url || o?.href || o?.link || '';
  
  // Try to find offerId in multiple places in the object structure
  let offerId = o?.id || o?.offerId || o?.adId || o?.advertisementId || 
                o?.advertisement?.id || o?.property?.id || o?.listingId ||
                o?.advertisementId || o?.adId;
  
  // Normalize URL - first try to use original URL if it's valid
  let url = '';
  
  if (slug) {
    // If slug is already a full URL, use it
    if (slug.startsWith('http')) {
      url = slug;
    } 
    // If starts with /pl/, prepend domain
    else if (slug.startsWith('/pl/')) {
      url = `https://www.otodom.pl${slug}`;
    } 
    // If starts with /, try to prepend /pl/ if needed
    else if (slug.startsWith('/')) {
      // Check if it's already a valid path
      if (slug.includes('/oferty/') || slug.includes('/oferta/')) {
        url = `https://www.otodom.pl${slug.startsWith('/pl/') ? slug : '/pl' + slug}`;
      } else {
        url = `https://www.otodom.pl/pl${slug}`;
      }
    }
    // If it's just an ID or slug, we'll handle it below
    else if (slug) {
      // If slug looks like an ID (all digits), build URL
      if (/^\d+$/.test(slug)) {
        const basePath = type === 'room' ? '/pl/oferty/wynajem/pokoj' : '/pl/oferty/wynajem/mieszkanie';
        // Try format without city first
        url = `https://www.otodom.pl${basePath}/${slug}`;
      } else {
        // Try to extract ID from slug
        const idMatch = slug.match(/(\d{6,})/);
        if (idMatch) {
          const basePath = type === 'room' ? '/pl/oferty/wynajem/pokoj' : '/pl/oferty/wynajem/mieszkanie';
          // Try format without city first
          url = `https://www.otodom.pl${basePath}/${idMatch[1]}`;
        }
      }
    }
  }
  
  // If we still don't have a valid URL, try to build from offerId
  if (!url || !isSpecificOffer(url)) {
    // Extract ID from URL if present
    if (!offerId || !/^\d+$/.test(String(offerId))) {
      const idFromUrl = (url || slug || o?.url || o?.href || '').match(/\/(\d{6,})\/?/);
      if (idFromUrl && idFromUrl[1]) {
        offerId = idFromUrl[1];
      } else {
        // Try to extract from any string field
        const allFields = JSON.stringify(o || {});
        const idMatch = allFields.match(/"id":\s*"?(\d{6,})"?/);
        if (idMatch && idMatch[1]) {
          offerId = idMatch[1];
        }
      }
    }
    
    // Build URL from offerId if we have one
    // Otodom URLs can be: /pl/oferty/wynajem/mieszkanie/{id} or /pl/oferty/wynajem/mieszkanie/{city}/{id}
    // Try without city first (simpler format)
    if (offerId && /^\d{6,}$/.test(String(offerId))) {
      const basePath = type === 'room' ? '/pl/oferty/wynajem/pokoj' : '/pl/oferty/wynajem/mieszkanie';
      // Try format without city first (more common)
      url = `https://www.otodom.pl${basePath}/${offerId}`;
      
      // If that doesn't validate, try with city
      if (!isSpecificOffer(url)) {
        const citySlug = CITY_MAP[fallbackCity] || '';
        if (citySlug) {
          url = `https://www.otodom.pl${basePath}/${citySlug}/${offerId}`;
        }
      }
    }
  }
  
  // Final validation: only return if URL points to a specific offer
  if (!url || !isSpecificOffer(url)) {
    console.log('[Otodom] Skipping offer - invalid URL:', { 
      originalSlug: slug, 
      offerId, 
      finalUrl: url,
      objectKeys: Object.keys(o || {})
    });
    return null;
  }
  
  const price = o?.totalPrice?.value ?? o?.price?.value ?? o?.price ?? undefined;
  const area = o?.area ?? o?.property?.area ?? undefined;
  const rooms = o?.rooms ?? o?.property?.rooms ?? undefined;
  return {
    source: 'otodom',
    title: o?.title || o?.name || '',
    url,
    pricePln: coerceNumber(price),
    img: pickImage(o),
    city: o?.locationLabel || o?.location || fallbackCity || '',
    type,
    size: coerceNumber(area),
    beds: coerceNumber(rooms),
  };
}

function extractOffersFromNextData(data, fallbackCity, type) {
  const candidates = [];
  const pushMapped = (arr) => {
    if (Array.isArray(arr)) {
      for (const o of arr) {
        const mapped = mapOffer(o, fallbackCity, type);
        // Only add if mapped is not null and has valid URL and title
        if (mapped && mapped.url && mapped.title && isSpecificOffer(mapped.url)) {
          candidates.push(mapped);
        }
      }
    }
  };
  // Known paths seen across versions
  pushMapped(data?.props?.pageProps?.data?.searchAds?.items);
  pushMapped(data?.props?.pageProps?.adList);
  pushMapped(data?.props?.pageProps?.results?.items);
  // Generic deep scan for arrays of objects that look like offers
  const stack = [data];
  const seen = new Set();
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) continue; seen.add(node);
    if (Array.isArray(node)) {
      if (node.length && typeof node[0] === 'object') {
        const arr = node
          .map((o) => {
            try { return mapOffer(o, fallbackCity, type); } catch { return null; }
          })
          .filter((x) => x && x.url && x.title);
        if (arr.length) candidates.push(...arr);
      }
    } else {
      for (const k of Object.keys(node)) stack.push(node[k]);
    }
  }
  // Deduplicate by URL
  const unique = [];
  const urls = new Set();
  for (const it of candidates) {
    if (!it.url || urls.has(it.url)) continue;
    urls.add(it.url);
    unique.push(it);
  }
  return unique;
}

export async function fetchFromOtodom({ city, type, priceMin, priceMax }) {
  const url = buildUrl({ city, priceMin, priceMax, type });
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache'
    }
  });
  const html = await res.text();
  const $ = cheerio.load(html);
  let items = [];
  const nextDataText = $('#__NEXT_DATA__').html() || $('script#__NEXT_DATA__').html();
  if (nextDataText) {
    try {
      const data = JSON.parse(nextDataText);
      items = extractOffersFromNextData(data, city, type);
    } catch (_) {
      // ignore JSON parse errors
    }
  }
  // Fallback: try scrape visible cards with multiple selectors
  if (items.length === 0) {
    const linkSelectors = [
      'a[href*="/pl/oferty/"]',
      'a[href*="/oferty/"]',
      'a[href*="/oferta/"]',
      '[data-cy*="listing"] a',
      'article a[href*="oferty"]'
    ];
    
    for (const linkSel of linkSelectors) {
      $(linkSel).each((_, el) => {
        let href = $(el).attr('href') || '';
        if (!href || (!href.includes('/oferty/') && !href.includes('/oferta/'))) return;
        
        // Normalize href to full URL
        if (!href.startsWith('http')) {
          href = href.startsWith('/') ? `https://www.otodom.pl${href}` : `https://www.otodom.pl/${href}`;
        }
        
        // Try to extract offer ID from href if it doesn't point to specific offer
        if (!isSpecificOffer(href)) {
          // Try to find ID in URL patterns like /oferty/wynajem/mieszkanie/warszawa?offerId=12345678
          const idMatch = href.match(/[?&](?:id|offerId|adId)=(\d+)/i) || 
                         href.match(/\/(\d{6,})\/?/); // 6+ digit number
          if (idMatch && idMatch[1]) {
            const basePath = type === 'room' ? '/pl/oferty/wynajem/pokoj' : '/pl/oferty/wynajem/mieszkanie';
            // Try format without city first (more common)
            href = `https://www.otodom.pl${basePath}/${idMatch[1]}`;
            
            // Validate - if not valid, try with city
            if (!isSpecificOffer(href)) {
              const citySlug = CITY_MAP[city] || '';
              if (citySlug) {
                href = `https://www.otodom.pl${basePath}/${citySlug}/${idMatch[1]}`;
              }
            }
          } else {
            // Skip this link if we can't extract a valid offer ID
            return;
          }
        }
        
        // Find parent container
        const parent = $(el).closest('article, [data-cy], [class*="listing"], [class*="offer"], [class*="card"]');
        const text = parent.length ? parent.text() : $(el).text();
        
        // Extract title - try multiple patterns
        const titleSelectors = ['h2', 'h3', '[data-cy="listing-item-title"]', '.title', '[class*="title"]'];
        let title = '';
        for (const titleSel of titleSelectors) {
          const titleEl = parent.find(titleSel).first();
          if (titleEl.length) {
            title = titleEl.text().trim();
            if (title.length > 5) break;
          }
        }
        if (!title) title = $(el).text().trim() || $(el).attr('title') || '';
        
        // Extract price - try multiple patterns
        const pricePatterns = [
          text.match(/([0-9\s,]{4,})\s*zł/i),
          text.match(/([0-9\s,]{4,})\s*PLN/i),
          text.match(/PLN\s*([0-9\s,]{4,})/i),
          text.match(/cena[:\s]+([0-9\s,]{4,})/i)
        ];
        let pricePln;
        for (const pattern of pricePatterns) {
          if (pattern) {
            pricePln = coerceNumber(pattern[1]);
            if (pricePln && pricePln > 100 && pricePln < 50000) break;
          }
        }
        
        // Extract image
        const img = parent.find('img').first().attr('src') || 
                   parent.find('img').first().attr('data-src') ||
                   parent.find('img').first().attr('data-lazy') || '';
        
        // Extract area
        const areaMatch = text.match(/(\d+(?:[.,]\d+)?)\s*m[²2]/i);
        const area = areaMatch ? Math.round(parseFloat(areaMatch[1].replace(',', '.'))) : undefined;
        
        // Only add if URL points to a specific offer (not a listing page)
        if (title && title.length > 5 && href.includes('otodom.pl') && isSpecificOffer(href)) {
          items.push({
            source: 'otodom',
            title: title.trim(),
            url: href,
            pricePln: pricePln && pricePln > 100 ? pricePln : undefined,
            img: img.startsWith('http') ? img : img ? `https://www.otodom.pl${img}` : '',
            city: city || '',
            type,
            size: area,
          });
        }
      });
      
      if (items.length > 0) break; // Found items, stop trying
    }
  }
  
  console.log(`[Otodom] Found ${items.length} items`);
  return items.slice(0, 50); // Limit to 50 items
}


