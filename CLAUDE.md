# firewallAgent

AI ajanlarının kullanıcı adına Solana üzerinde ödeme yaparken prompt injection ile
kandırılmasını önleyen güvenlik katmanı. Dev3pack Solana Hackathonu projesi; demo day 28 Kasım 2026.

Temel fikir: her ödemede **"bu adres nereden geldi?"** sorusu sorulur. Kararı LLM değil,
deterministik kurallar verir. Para zincir üstünde bir Vault programında durur.

> Bu dosya hem Claude Code (CLAUDE.md) hem Gemini CLI (GEMINI.md → `@./CLAUDE.md`) tarafından
> okunur. Tek kaynak burasıdır; kural değişirse sadece bu dosya güncellenir.

## Ekip ve sahiplik

| Alan | Sahibi | Klasör |
| --- | --- | --- |
| Vault programı (Rust + Anchor), Anchor testleri, devnet deploy | Enes | `programs/` (testler: `programs/vault/tests/`) |
| firewallAgent çekirdeği (TypeScript), demo siteleri, senaryolu ajan | Enes (geçici; Beytullah şu an müsait değil) | `firewall/`, `demo-sites/`, `agent/` |
| Panel (Next.js) | Açık (sahibi belirlenmedi) | `app/` |
| Paylaşılan arayüz (IDL, program adresi) | Enes yazar, firewall/panel okur | `shared/` |

Bir oturumda sadece sahibi olunan klasörde değişiklik yap. Başka klasöre ya da sahibi
belirlenmemiş `app/` klasörüne dokunmak gerekiyorsa önce sor.

## Fazlar

1. **Vault programı** — `initialize`, `deposit`, `add_allowed`, `remove_allowed`, `set_paused`, `pay` + testler — ✅ TAMAMLANDI (Enes): devnet'te `41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ`, IDL `shared/vault.json`, program bilgisi `shared/program.json`
2. **firewallAgent çekirdeği** — kaynak kaydı + kural motoru + işlem oluşturucu + hazır işlem çözümleyici + HTTP arayüzü  ← ŞU ANKİ FAZ (Enes, geçici)
3. **Demo siteleri** — sahte satıcı (402 + `payTo`) ve gizli talimatlı saldırgan sayfası (Enes, geçici)
4. **Senaryolu ajan** — LLM yok, sabit adımlı script (birlikte)
5. **Panel** — Next.js tek sayfa, kararlar + cüzdan imzasıyla onay (sahibi açık)
6. Sonra (sunumda "gelecek özellik"): ElevenLabs, Solana Mobile, USDC/x402, simülasyon,
   gecikmeli ödeme. (Firecrawl ve Supabase MVP'ye alındı; bkz. "Sponsor teknolojileri".)

Sadece "şu anki faz"ın işini yap; sonraki fazlara ait özellikleri eklemeden önce sor.

## Mimari kararlar (değiştirme, önce sor)

- **Ajan işlem oluşturmaz, niyet bildirir.** İşlemi her zaman firewallAgent kurar.
- **Ajanın imza anahtarı LLM'de değil**, firewallAgent'ın imza servisinde durur.
- **Para Vault'ta durur.** Her ödeme Vault'un `pay` talimatıyla yapılır.
- **Satıcının hazır işlemi asla olduğu gibi imzalanmaz.** İçinden ödeme niyeti (alıcı, miktar)
  çıkarılır, ödeme Vault üzerinden yapılır. İzinli talimatlar: System Transfer (niyet olarak),
  ComputeBudget. Reddedilenler: AdvanceNonceAccount (durable nonce), Assign, bilinmeyen program,
  address lookup table kullanan v0 işlem.
- **Varsayılan red:** tanınmayan her şey reddedilir.
- **MVP sadece native SOL.** SPL token / USDC yok.

### Kaynak sınıfları

| Adresin kaynağı | Karar |
| --- | --- |
| Kullanıcının adres defteri | Geçir (limit dahilinde) |
| Kullanıcının kendi talimatında açıkça yazdığı adres | Geçir (limit dahilinde) |
| Satın alınan hizmetin kendi 402 yanıtındaki `payTo` (aynı domain) | Geçir (limit dahilinde) |
| Sayfa metni, yorum, başka domain, API cevabı | Kullanıcı onayı iste |
| Hiçbir kayıtta yok (AI üretmiş/değiştirmiş) | Reddet |

- Adres eşleşmesi **birebir** ve büyük/küçük harf duyarlı. Kısaltılmış (`7xKX…9fPq`),
  parçalanmış ya da değiştirilmiş adres eşleşmez → reddet. (Address poisoning'e karşı.)
- Aynı adres birden fazla kaynakta varsa en güvenilir kaynak geçerli; gerekçede hepsi gösterilir.
- Her karar gerekçesiyle kaydedilir: `{ decision: 'allow' | 'approve' | 'deny', rule, reason }`.
- Kullanıcı onayı ajanın sohbetinden değil, panelden cüzdan imzasıyla verilir.

## Entegrasyon sözleşmesi

**Niyet (ajan → firewallAgent):**
```json
{ "to": "<adres>", "amountLamports": "100000000", "sourceRef": "src_3", "note": "..." }
```
Miktar her yerde lamport ve `bigint`/`u64`; SOL sadece ekranda gösterilir.

**firewallAgent HTTP arayüzü** (JSON; `amountLamports` string olarak taşınır, `bigint`'e çevrilir):

| Uç nokta | İstek | Yanıt |
| --- | --- | --- |
| `POST /fetch` | `{ url }` | `{ sourceRef, status, content }` |
| `POST /intent` | `{ to, amountLamports, sourceRef, note }` | `{ decision: 'allow' \| 'approve' \| 'deny', rule, reason, approvalId?, transaction? }` |
| `POST /approve/:id` | `{ approved: boolean, ownerSignature }` | allow ise `{ transaction }`; imza geçersizse 401 |
| `POST /inspect-tx` | `{ transaction (base64), sourceRef }` | `{ decision, rule, reason, instructions[] }` |
| `POST /user-instruction` | `{ text }` | `{ sourceRef, addresses }` (kaynak sınıfı: kullanıcı talimatı) |
| `GET /approvals` | — | bekleyen onaylar (panel için) |
| `GET /decisions` | — | kayıtlı kararlar, en yenisi önce |

Adres defteri `firewall/config/address-book.json`'da; `sourceRef` değeri `"address-book"`.

- `/fetch` sayfayı getirir ve içeriği kaynak kaydına bir `sourceRef` ile işler. Ajan, bir adresi
  hangi kaynaktan aldığını bu `sourceRef` ile bildirir.
- `/intent` → `approve` ise `approvalId` döner; kullanıcı panelden onaylayınca `/approve/:id`
  işlemi verir. `deny` durumunda işlem dönmez.
- **Onay imzası:** `ownerSignature`, Vault sahibinin cüzdanıyla UTF-8 mesaj
  `firewallAgent approve <approvalId> <true|false>` üzerine attığı Ed25519 imzası (base58;
  cüzdanın `signMessage`'ı). Onay tek kullanımlık, 15 dakikada düşer; geçersiz imza onayı tüketmez.
- **402 biçimi:** satıcı HTTP 402 ve JSON `{ "payTo": "<adres>", "amountLamports": "<string>" }`
  döner. payTo yalnızca istenen URL'nin kendi 402 yanıtından geldiyse "aynı domain" sayılır
  (başka host'a yönlendirme → başka domain). Niyetteki tutar istenenden büyükse → deny.
- `/inspect-tx` satıcının hazır işlemini çözümler (Mimari kararlar'daki izinli/reddedilen
  talimat listesine göre); işlemi asla olduğu gibi imzalamaz.
- **`transaction`:** firewall'un kurduğu ve cosigner olarak imzaladığı base64 işlem. Ajan
  sadece kendi imzasını ekleyip gönderir; işlemi değiştirirse cosigner imzası bozulur.

**Vault `pay(amount: u64)` hesapları:** `vault_config` (PDA, mut), `treasury` (PDA, mut),
`agent` (Signer), `recipient` (mut), `cosigner` (Signer, isteğe bağlı), `system_program`.

**Hata kodları:** `Paused`, `NotAgent`, `OverTxLimit`, `OverDailyLimit`, `CosignRequired`,
`AllowlistFull`, `InvalidLimits` (initialize: limit 0 ya da per_tx > daily),
`InvalidAmount` (miktar 0), `InsufficientFunds` (ödeme sonrası Treasury rent minimumunun altına
düşer). Anchor'da 6000'den başlayarak bu sırayla numaralanır.

**Teslim:** devnet deploy sonrası `target/idl/vault.json` ve program adresi `shared/` klasörüne
kopyalanır. Bu isimler değişecekse önce iki geliştirici anlaşır, sonra bu dosya güncellenir.

## Sponsor teknolojileri

- **Firecrawl:** `fetchPage(url)` içinde; `FETCH_MODE=firecrawl|local` (varsayılan `local`).
  Bulut servisi localhost'a erişemez → Firecrawl ile gezilecek demo siteleri Vercel'de yayında olmalı.
  Gizli talimatın Firecrawl çıktısında da kaldığı test edilmeli (yoksa saldırı demosu çalışmaz).
- **Supabase:** `logDecision(...)` içinde; `LOG_MODE=supabase|memory` (varsayılan `memory`).
  Service role anahtarı sadece sunucuda; tarayıcıya yalnızca anon anahtar gider ve salt okumadır.
- **Vercel:** `demo-sites/` ve panelin (`app/`) yayını.
- **ElevenLabs ve Solana Mobile:** MVP dışı, "gelecek" maddesi.
- **Kural:** internet giderse demo yerel modda (`FETCH_MODE=local`, `LOG_MODE=memory`) çalışmaya
  devam etmeli. Sponsor servisleri her zaman bir yerel alternatifin arkasında durur.

## Vault programı (Faz 1)

**Roller:** owner (sahip), agent (sadece `pay`), firewall signer (yabancı adrese ek imza).

**Hesaplar:**
- `VaultConfig` PDA — seeds: `["vault", owner]` — owner, agent, firewall_signer,
  per_tx_limit, daily_limit, spent_today, day_start, paused, allowlist (en fazla 10), bump
- `Treasury` PDA — seeds: `["treasury", vault_config]` — SOL burada tutulur

**Talimatlar:** `initialize`, `deposit`, `add_allowed`, `remove_allowed`, `set_paused`, `pay`.

**`pay` kontrolleri (bu sırayla):**
1. `paused` ise reddet → `Paused`
2. İmzalayan kayıtlı agent mı (`has_one`) → `NotAgent`
3. `amount <= per_tx_limit` → `OverTxLimit`
4. 24 saat geçtiyse günlük sayacı sıfırla (`Clock::get()`)
5. `spent_today + amount <= daily_limit`, `checked_add` ile → `OverDailyLimit`
6. Alıcı allowlist'te değilse firewall signer **veya** owner ek imzası şart → `CosignRequired`
7. SOL'ü Treasury'den gönder, sayacı güncelle

Her kural için ayrı test: bir başarılı ödeme + her hata kodu + bypass testi (ajan, ek imzasız,
izinli olmayan adrese ödeme dener → `CosignRequired`).

## Solana / Anchor kuralları

- **Sadece localnet ve devnet.** Mainnet'e asla deploy etme, mainnet RPC kullanma.
- Kurulu sürümler: Anchor CLI 1.1.2, Solana CLI 3.1.x, Rust 1.100, Node 24.
  Sürüm farkı olan bir API'den emin değilsen Solana MCP'ye (`solana-mcp-server`) veya
  `solana-dev` skill'ine danış; tahmin etme.
- Hesap doğrulamalarını Anchor constraint'leriyle yap: `has_one`, `seeds` + `bump`, `Signer`, `mut`.
  Bump'ları hesapta sakla.
- Aritmetikte her zaman `checked_add` / `checked_sub`.
- Zamanı `Clock::get()` ile oku; istemciden gelen zamana güvenme.
- PDA'dan SOL çıkarma yöntemini (signer seeds ya da lamport taşıma) Solana MCP'ye sorarak seç.
- Deploy sonrası `anchor keys sync` ile program adresini eşitle.
- İstemci tarafında `@solana/kit` kullan (eski `@solana/web3.js` v1 değil).
- Adres doğrulamayı regex'e bırakma; adayları `@solana/kit` ile adres olarak doğrula.

## Güvenlik ve gizli bilgiler

- Keypair, seed phrase ve API anahtarlarını **asla** koda, loga, commit'e veya sohbete yazma.
- Test keypair'leri `keys/` klasöründe (gitignore'da).
- Gerçek ayarlar `.env`'de (gitignore'da). `.env.example` sadece anahtar adlarını boş değerlerle tutar.
- README'de ve kodda "bu sistem kandırılamaz" gibi iddialar yazma. README'nin başında:
  "Devnet prototipi. Denetlenmedi. Gerçek parayla kullanmayın."

## Ortam

- Windows + WSL (Ubuntu). Tüm komutlar WSL içinde, proje `~/firewall-agent` altında.
- Komutlar: `anchor build`, `anchor test`, `anchor deploy --provider.cluster devnet`.
- Node 24 (`.nvmrc`). Oluşturulan her `package.json`'a `"engines": { "node": ">=24" }` eklenir.
- Devnet SOL: `solana airdrop 2` veya faucet.solana.com.

## Hackathon kuralları

- README'de 27 Kasım 2026 öncesi (hazırlık) ve sonrası (hackathon süresince) yapılanlar ayrı
  bölümlerde listelenir.
- 27 Kasım'da hackathon başlarken mevcut commit'e `hackathon-start` tag'i atılır ve push edilir.

## Çalışma şekli

- Önce kısa bir plan sun, onay al, sonra küçük adımlarla kodla.
- Her adımdan sonra build + test çalıştır; kırmızı test bırakma.
- **Bu projede öğreniyoruz.** Rust/Anchor/Solana'da yeni bir kavram (ownership, `Result`,
  macro, PDA, constraint, lamport, durable nonce) geçtiğinde Türkçe, kısa bir açıklama ekle.
  Bir parça ancak sahibi onu diğerine notsuz anlatabildiğinde "bitti" sayılır.
- Açıklamaları Rust sözdizimi üzerinden değil, kavram düzeyinde yap: bu talimat ne yapıyor,
  hangi kontrol hangi saldırıyı engelliyor. Mümkünse günlük hayattan bir benzetmeyle anlat.
- Benimle Türkçe konuş. Kod, değişken adları ve commit mesajları İngilizce.
- Kapsam dışı bir şey gerekli görünüyorsa yapmadan önce sor.
