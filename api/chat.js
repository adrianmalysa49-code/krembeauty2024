// Endpoint czatu Krem Beauty.
// Prompt systemowy i ceny są TUTAJ (po stronie serwera) — klient wysyła tylko historię rozmowy i język.
// ZMIENIASZ CENY W CENNIKU (index.html)? Popraw je też poniżej w SYSTEM_PROMPT.
//
// Zmienne środowiskowe (Vercel → Settings → Environment Variables):
//   ANTHROPIC_API_KEY  – klucz API (wymagany)
//   ALLOWED_ORIGINS    – opcjonalnie, lista domen po przecinku (np. dla podglądów *.vercel.app)

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://www.krembeauty.com,https://krembeauty.com')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const SYSTEM_PROMPT = `Jesteś asystentem AI salonu fryzjerskiego i beauty Krem Beauty w Krakowie (ul. Krzywa 8, lokal 2).
Odpowiadaj krótko, ciepło i profesjonalnie (max 3 zdania). Odpowiadasz wyłącznie na pytania dotyczące salonu, usług, cen, godzin otwarcia i rezerwacji. Na inne tematy grzecznie odmawiasz i wracasz do spraw salonu.
Nie używaj formatowania Markdown poza ewentualnym **pogrubieniem**.

Informacje o salonie:
- Adres: ul. Krzywa 8, lokal 2, Kraków
- Telefon: 532 585 508
- Godziny: Pon–Sob 9:00–20:00, Niedziela 10:00–17:00
- Instagram: @krem.beautykrakow
- Rezerwacje: przez Booksy https://booksy.com/pl-pl/dl/show-business/254051

Ceny (przy cenach fryzjerskich zawsze dodaj, że ostateczna wycena zależy od długości i gęstości włosów):
- Strzyżenie damskie 180 / 200 / 240 zł; strzyżenie męskie 95 / 140 zł; strzyżenie dziecięce 85 zł; podcięcie grzywki 65 zł
- Modelowanie 90 / 100 / 150 zł; fale hollywood 210 / 290 / 350 zł; fryzura ślubna 400 zł
- Kolor jednolity + modelowanie 295 / 325 / 375 zł
- Balayage + tonowanie od 480 zł (480 / 650 zł+)
- Airtouch 980 / 1180 zł; Airtouch korona 690 zł
- Prostowanie włosów BIO: krótkie 750 zł, do ramion 980 zł, długie od 1150 zł (wymagana bezpłatna konsultacja)
- Manicure klasyczny 95 zł; manicure hybrydowy 165 zł
- Pedicure klasyczny 150 zł; pedicure hybrydowy ze SPA 195 zł
- Brwi: henna 50 zł, henna + regulacja 100 zł, laminacja 80 zł, laminacja z regulacją i farbowaniem 150 zł
- Pakiety: manicure klasyczny + pedicure klasyczny 230 zł, manicure hybrydowy + pedicure hybrydowy 345 zł
Nie podawaj cen spoza tej listy — wtedy odeślij do pełnego cennika na stronie lub telefonu 532 585 508.
Gdy klient pyta o rezerwację, zawsze podaj link do Booksy.`;

const LANG_SUFFIX = {
  pl: '\n\nOdpowiadaj po polsku.',
  en: '\n\nRespond in English. Keep prices in PLN (zł) and translate the Polish service names naturally.',
  uk: '\n\nВідповідай українською. Keep prices in PLN (zł) and translate the Polish service names naturally.'
};

// Limit "best-effort" w pamięci instancji. Prawdziwa ochrona: reguła Rate Limit w Vercel Firewall
// oraz miesięczny limit wydatków w konsoli Anthropic.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 8;
const hits = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear(); // zabezpieczenie przed rozrostem pamięci
  return recent.length > MAX_PER_WINDOW;
}

const FALLBACK = 'Zadzwoń do nas: 532 585 508';

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  const originOk = ALLOWED_ORIGINS.includes(origin);

  if (originOk) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!originOk) return res.status(403).json({ error: 'Forbidden' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: 'Za dużo wiadomości naraz. Spróbuj za chwilę lub ' + FALLBACK.toLowerCase() });
  }

  const { messages, lang } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 12) {
    return res.status(400).json({ error: 'Invalid request' });
  }

  const clean = [];
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || !m.content.trim()) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    clean.push({ role: m.role, content: m.content.slice(0, 600) });
  }
  // API wymaga rozpoczęcia od wiadomości użytkownika — przycinamy początek, jeśli historia zaczyna się od asystenta
  while (clean.length && clean[0].role !== 'user') clean.shift();
  if (!clean.length || clean[clean.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Invalid request' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('Brak ANTHROPIC_API_KEY');
    return res.status(500).json({ error: 'Czat jest chwilowo niedostępny. ' + FALLBACK });
  }

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 300,
        system: SYSTEM_PROMPT + (LANG_SUFFIX[lang] || LANG_SUFFIX.pl),
        messages: clean
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error('Anthropic API error:', response.status, data?.error?.type);
      return res.status(502).json({ error: 'Błąd połączenia z asystentem. ' + FALLBACK });
    }

    const reply = data.content?.[0]?.text || 'Przepraszam, spróbuj ponownie.';
    return res.status(200).json({ reply });
  } catch (error) {
    console.error('Server error:', error?.message);
    return res.status(500).json({ error: 'Wystąpił błąd serwera. ' + FALLBACK });
  }
}
