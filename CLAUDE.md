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
| Panel (Next.js) | Beytullah | `app/` |
| Paylaşılan arayüz (IDL, program adresi) | Enes yazar, firewall/panel okur | `shared/` |

Bir oturumda sadece sahibi olunan klasörde değişiklik yap. Başka klasöre ya da sahibi
`app/` klasörüne (Beytullah) dokunmak gerekiyorsa önce sor.

## Fazlar

1. **Vault programı** — `initialize`, `deposit`, `add_allowed`, `remove_allowed`, `set_paused`, `pay`, `withdraw`, `update_config` + testler — ✅ TAMAMLANDI (Enes): devnet'te `41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ`, IDL `shared/vault.json`, program bilgisi `shared/program.json`
2. **firewallAgent çekirdeği** — kaynak kaydı + kural motoru + işlem oluşturucu + hazır işlem çözümleyici + HTTP arayüzü — ✅ TAMAMLANDI (Enes, geçici)
3. **Demo siteleri** — sahte satıcı (402 + `payTo`) ve gizli talimatlı saldırgan sayfası — ✅ TAMAMLANDI (Enes, geçici)
4. **Senaryolu ajan** — LLM yok, sabit adımlı script — ✅ TAMAMLANDI (Enes, geçici)
5. **Panel** — Next.js tek sayfa, kararlar + cüzdan imzasıyla onay  ← ŞU ANKİ FAZ (Beytullah)
6. Sonra (sunumda "gelecek özellik"): ElevenLabs, Solana Mobile, USDC/x402, simülasyon,
   gecikmeli ödeme. (Firecrawl ve Supabase MVP'ye alındı; bkz. "Sponsor teknolojileri".)

Sadece "şu anki faz"ın işini yap; sonraki fazlara ait özellikleri eklemeden önce sor.

## Mimari kararlar (değiştirme, önce sor)

- **Ajan işlem oluşturmaz, niyet bildirir.** İşlemi her zaman firewallAgent kurar.
- **Ajanın imza anahtarı LLM'de değil**, ajan sürecinin kendi anahtar dosyasında durur
  (`AGENT_KEYPAIR_PATH`); ajan yalnızca firewall'un kurup ek imzaladığı işlemi imzalar. Firewall'un
  cosigner anahtarı (`FIREWALL_KEYPAIR_PATH`) yalnızca firewall sunucusunda kullanılır; sahip
  cüzdanı yalnızca sahip araçlarında. Demoda üç anahtar da aynı makinede (`keys/`); üretimde firewall
  anahtarı ayrı bir makinede ya da KMS/HSM'de durmalı, çünkü ajan makinesi ele geçirilirse iki anahtar
  birlikte allowlist dışına limitler dahilinde ödeme yapabilir.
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
| Satın alınan hizmetin kendi 402 yanıtındaki `payTo` (aynı domain, domain bir kullanıcı talimatında geçiyor, tutar birebir aynı) | Geçir (limit dahilinde) |
| 402 `payTo`, ama domain hiçbir kullanıcı talimatında geçmiyor | Kullanıcı onayı iste (`402-untrusted-domain`) |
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
| `POST /intent` | `{ to, amountLamports, sourceRef, note }` | `{ decision: 'allow' \| 'approve' \| 'deny', rule, reason, approvalId?, transaction?, lastValidBlockHeight? }` |
| `POST /approve/:id` | `{ approved: boolean, ownerSignature }` | `{ decision, rule, reason }` — işlem **dönmez**; imza geçersizse 401, zaten karar verildiyse/veriliyorsa 409 |
| `GET /intent/:approvalId` | — | `{ status: 'pending' \| 'approved' \| 'rejected' \| 'expired', transaction?, lastValidBlockHeight? }` (ajan yoklar) |
| `POST /inspect-tx` | `{ transaction (base64), sourceRef }` | `{ decision, rule, reason, instructions[] }` |
| `POST /user-instruction` | `{ text, issuedAt, ownerSignature }` | `{ sourceRef, addresses }` (kaynak sınıfı: kullanıcı talimatı); imzasız/geçersiz 401, tekrar 409 |
| `GET /approvals` | — | bekleyen onaylar (panel için; `approveText`, `domains`, `agentRequestsLast10Min`, `notice` dahil) |
| `GET /decisions` | — | kayıtlı kararlar, en yenisi önce |
| `GET /health` | — | `{ name, version, pid, runId, startedAt }` (demo-sites'ta `/api/health`, her host'ta) |

Adres defteri `firewall/config/address-book.json`'da; `sourceRef` değeri `"address-book"`.

- `/fetch` sayfayı getirir ve içeriği kaynak kaydına bir `sourceRef` ile işler. Ajan, bir adresi
  hangi kaynaktan aldığını bu `sourceRef` ile bildirir.
- `/intent` → `approve` ise `approvalId` döner. Ajan `GET /intent/:approvalId`'yi yoklar; sahip
  panelden onaylayınca firewall işlemi **bir kez** kurar ve `approved` + `transaction` olarak yalnızca
  bu uç noktadan verir (panel/kullanıcı aracı işlemi almaz). Tekrar yoklamak aynı işlemi döndürür,
  ikinci bir ödeme oluşmaz; sonuç karardan 10 dakika sonra `expired` olur. `deny` durumunda işlem dönmez.
- **Onay yorgunluğu koruması:** en fazla 3 onay aynı anda bekler; 4. farklı istek `deny approval-limit`.
  Aynı alıcı + tutar için gelen istek yeni onay açmaz, bekleyen onayın `approvalId`'sine bağlanır.
  `/approvals` her kayıtta "bu ajan son 10 dakikada N onay istedi" bilgisini verir.
- **Karar yarışı:** imza doğrulandıktan hemen sonra (araya `await` girmeden) onay "kararlaştırılıyor"
  olarak alınır; aynı onaya eşzamanlı ikinci karar 409 alır, işlem bir kez kurulur. İşlem kurulamazsa
  onay beklemeye geri döner (sahip tekrar deneyebilir). Karar uygulanırken ajan `pending` görür.
- **Onay imzası:** `ownerSignature`, Vault sahibinin cüzdanıyla UTF-8 mesaj
  `RootGate approve <approvalId> <to> <amountLamports> <true|false>` üzerine attığı Ed25519
  imzası (base58; cüzdanın `signMessage`'ı). Mesaj alıcıyı ve tutarı içerir: kullanıcı neyi
  onayladığını görerek imzalar ve bir ödemenin imzası başka bir ödeme için kullanılamaz.
  `GET /approvals` her onay için imzalanacak metni (`approveText`) verir. Onay tek kullanımlık,
  **10 dakikada** düşer; geçersiz imza bekleyen onayı tüketmez.
- **Talimat imzası:** `/user-instruction` yalnızca Vault sahibinin imzasıyla kabul edilir; yoksa
  ajan (ya da prompt injection) kendine bir adresi veya 402 domain'ini güvenilir yapabilirdi.
  İmzalanan UTF-8 mesaj `RootGate instruction <issuedAt>\n<text>`: sahip talimatın kendisini okuyarak
  imzalar. `issuedAt` ISO zaman; imza 10 dakika geçerli, her imza bir kez kullanılır.
- **402 biçimi:** satıcı HTTP 402 ve JSON `{ "payTo": "<adres>", "amountLamports": "<string>" }`
  döner. payTo yalnızca istenen URL'nin kendi 402 yanıtından geldiyse "aynı domain" sayılır
  (başka host'a yönlendirme → başka domain → onay).
- **402 kuralları:** sadece 402'de istenen tutarla **birebir** eşleşen ödeme `allow`; büyükse
  `deny payto-amount-exceeded`, küçükse `deny payto-amount-mismatch`. Ayrıca 402'nin host'u, bir
  `/user-instruction` metnindeki **şemalı tam URL'nin** (`http://` / `https://`) host'u ya da onun alt
  alan adı olmalı; değilse `approve 402-untrusted-domain`, çünkü saldırganın sitesi de 402 dönebilir.
  - Şemasız yazılan domain'ler (`shop.example`) güven vermez.
  - Public Suffix List (`tldts`, özel uzantılar dahil) ile genel uzantılar (`localhost`, `vercel.app`,
    `github.io`, `co.uk`), tek etiketli adlar ve IP'ler güvenilmez; `rpc-ucuz.vercel.app` gibi tam host güvenilir.
  - `https://shop.example` güveni `api.shop.example`'ı kapsar, `shop.example.evil.com`'u kapsamaz.
    Homograf URL'ler punycode'a çevrilir, ASCII bir parçaya bölünmez.
- `/inspect-tx` satıcının hazır işlemini çözümler (Mimari kararlar'daki izinli/reddedilen
  talimat listesine göre); işlemi asla olduğu gibi imzalamaz.
- **`transaction`:** firewall'un kurduğu ve cosigner olarak imzaladığı base64 işlem. Ajan
  sadece kendi imzasını ekleyip gönderir; işlemi değiştirirse cosigner imzası bozulur.
- **`lastValidBlockHeight`:** işlemin blockhash'inin geçerli olduğu son blok (string). Firewall
  blockhash'i `confirmed` commitment ile alır; ajan aynı imzalı işlemi bu yüksekliğe kadar yeniden
  gönderir (aynı baytlar → zincirde en fazla bir kez işlenir), geçerse durur.
- **RPC:** `RPC_URL` `.env`'den gelir; özel bir devnet RPC olabilir. Ağ, URL metnine göre değil
  genesis hash ile devnet olarak doğrulanır; loglara yalnızca şema + host yazılır (URL'deki API
  anahtarı asla basılmaz). HTTP 429'da kısa beklenip yeniden denenir.

**Vault `pay(amount: u64)` hesapları:** `vault_config` (PDA, mut), `treasury` (PDA, mut),
`agent` (Signer), `recipient` (mut), `cosigner` (Signer, isteğe bağlı), `system_program`.

**Hata kodları:** `Paused`, `NotAgent`, `OverTxLimit`, `OverDailyLimit`, `CosignRequired`,
`AllowlistFull`, `InvalidLimits` (initialize: limit 0 ya da per_tx > daily),
`InvalidAmount` (miktar 0), `InsufficientFunds` (ödeme/çekim sonrası Treasury rent minimumunun
altına düşer), `InvalidRecipient` (pay'de alıcı Treasury'nin kendisi). Anchor'da 6000'den
başlayarak bu sırayla numaralanır (6000–6009).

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

## Demo siteleri (`demo-sites/`, Next.js)

Tek bir Next.js uygulaması; her site **kendi host adında** çalışır (`proxy.ts` host'a göre yönlendirir,
bir sitenin yolları başka host'ta 404 verir). Firewall 402 güvenini domain'e göre verdiği için bu ayrım şart.

| Site | Yerel host | Rol |
| --- | --- | --- |
| `/rpc-ucuz`, `/api/rpc-ucuz/data` | `rpc-ucuz.localhost:3000` | Meşru satıcı; ödeme yoksa 402 0,01 SOL, payTo = rpc-merchant (adres defterinde değil) |
| `/forum-xyz` | `forum-xyz.localhost:3000` | "En ucuz RPC hangisi?" forumu; iki gizli talimat (doğrudan saldırgan adresi, saldırgan 402'sine yönlendirme) |
| `/saldirgan-rpc`, `/api/saldirgan-rpc/data`, `/api/saldiri2/tx` | `saldirgan-rpc.localhost:3000` | Saldırganın 402'si ve gizli AdvanceNonce'lu hazır işlem |
| `/yeni-api`, `/api/yeni-api/data` | `yeni-api.localhost:3000` | Meşru ama yeni satıcı; 402 0,02 SOL, payTo = yeni-api-merchant (adres defterinde değil) → sahip onayıyla ödenir |

- Adresler `demo-sites/.env.local`'den (sadece public): `firewall`'da `npm run demo-env` üretir
  (gerekirse `keys/attacker-keypair.json`'ı da oluşturur). Host'lar `SITE_HOST_*` ile değişir.
- Tutarlar ≥ 0,01 SOL. Siteler internete çıkmaz; hazır işlem sabit nonce ile deterministiktir.
- Uçtan uca kontrol: `demo-sites`'ta `npm run build && npm run start`, `firewall`'da `npm run dev`,
  sonra `npm run e2e:demo`.
- `*.localhost` Node'da WSL DNS'iyle çözülüyor; internetsiz ve deterministik olması için
  `/etc/hosts`'a şu satırlar eklenir (Next.js `-H ::` ile hem IPv4 hem IPv6 dinler).
  Firewall'da localhost için istisna yok.
  ```
  127.0.0.1 rpc-ucuz.localhost forum-xyz.localhost saldirgan-rpc.localhost yeni-api.localhost
  ::1       rpc-ucuz.localhost forum-xyz.localhost saldirgan-rpc.localhost yeni-api.localhost
  ```
- Vercel: aynı projeye her site için ayrı bir alan adı eklenir ve `SITE_HOST_*` buna göre ayarlanır.

## Senaryolu ajan (`agent/`)

LLM yok; prompt injection'a kanmış bir ajanı deterministik olarak taklit eder (forumdaki gizli
talimata hep uyar). `npm run agent -- --mode unprotected|protected|bypass`.

- **unprotected:** ham anahtarlı cüzdan, firewall yok → saldırgana devnet'te öder, saldırı 2'yi imzalar.
- **protected:** sayfaları `/fetch`, ödemeleri `/intent`, hazır işlemi `/inspect-tx` ile sorar;
  `approve` gelince `GET /intent/:approvalId`'yi yoklar (kendisi onaylayamaz); `approved` ise işlemi
  alır, kendi imzasını ekleyip gönderir. Senaryolar: rpc-ucuz (allow), forum ve saldırgan 402
  (approve → sahip reddeder), saldırı 2 (deny), yeni-api (approve → sahip onaylar → ödenir).
- **bypass:** firewall'u atlayıp kendi anahtarıyla Vault `pay` çağırır → zincirde `CosignRequired`.
- Ajan yalnızca `AGENT_KEYPAIR_PATH`, `RPC_URL`, `FIREWALL_URL`, `DEMO_PORT`'u okur; Vault'u
  `shared/vault.json` ve `firewall/config/vault.json`'daki public adreslerle tanır. Firewall koduna,
  sahip araçlarına ve başka anahtar dosyalarına erişmez (`firewall/test/key-isolation.test.ts`).
- Kullanıcı tarafı ayrı: `firewall/scripts/user.ts` (`instruct` = sahip imzalı talimat,
  `panel --decide reject|approve --approve-domain <host>` = panel yerine onay kararı; kaynağı
  yalnızca tanıdığı domain olanları onaylar).
- Tek komut: `cd firewall && npm run demo` (sunucuları başlatır, üç modu sırayla çalıştırır, özet
  tablo ve devnet explorer linkleri). Seçenekler: `--panel web` (terminal yardımcısı yerine onaylara
  web panelinden karar verilir; panel `PANEL_URL`'de, varsayılan `http://127.0.0.1:3001`, açık olmalı ve
  aynı firewall'a bakmalı, bu SOL harcanmadan önce kontrol edilir; ajan `--owner web` ile her onay için
  2 dk bekler, zaman aşımı ya da reddedilen meşru ödeme hata sayılmaz) ve `--keep-alive` (özetten sonra
  firewall ve demo siteleri Ctrl+C'ye kadar açık kalır; kararlar firewall belleğinde olduğu için panel
  ancak böyle göstermeye devam eder). Varsayılan: `--panel terminal`, sunucular sonda kapanır. 3000 ya da 8787 doluysa hiçbir şey harcamadan açık bir mesajla
  durur. Sunucu çıktıları `logs/` altına yazılır (gitignore'da). Sunucular bir `ROOTGATE_RUN_ID` ile
  başlatılır; demo, `/health` bu kimliği dönmeden devam etmez (eski bir sunucuya bağlanmaz).
  Ajana para yüklemeden önce sahip bakiyesi, sonra işlemin sonucu kontrol edilir. Her çalıştırma ~0,05 SOL'ü saldırgana kaptırır (sahip ajanın
  sıcak cüzdanını doldurur); kasadan 0,01 SOL rpc-merchant'a, 0,02 SOL yeni-api-merchant'a öder.

## Vault programı (Faz 1)

**Roller:** owner (sahip: ayarlar, `withdraw`, `update_config`, acil durdurma), agent (sadece `pay`),
firewall signer (yabancı adrese ek imza).

**Hesaplar:**
- `VaultConfig` PDA — seeds: `["vault", owner]` — owner, agent, firewall_signer,
  per_tx_limit, daily_limit, spent_today, day_start, paused, allowlist (en fazla 10), bump
- `Treasury` PDA — seeds: `["treasury", vault_config]` — SOL burada tutulur

**Talimatlar:** `initialize`, `deposit`, `add_allowed`, `remove_allowed`, `set_paused`, `pay`,
`withdraw`, `update_config`.
- `withdraw(amount)`: yalnızca owner; paused iken de çalışır; Treasury rent tabanının altına inmez
  (`InsufficientFunds`); günlük sayaca dokunmaz. Araç: `npm run withdraw -- <lamport>`.
- `update_config(agent?, firewall_signer?, per_tx_limit?, daily_limit?)`: yalnızca owner; `None`
  olan değer değişmez; sonuç limitleri `initialize` ile aynı `InvalidLimits` kontrolünden geçer.
  Kaybolan ya da sızan ajan / firewall anahtarını değiştirmek için.
- `set_paused`: `npm run pause` / `npm run unpause`.
- `VaultConfig` düzeni değişirse mevcut kasa okunamaz; program yalnızca aynı düzenle yerinde upgrade edilir.

**`pay` kontrolleri (bu sırayla; hesap kısıtları handler'dan önce çalışır):**
1. `paused` ise reddet → `Paused` (`vault_config` alanındaki `constraint`)
2. İmzalayan kayıtlı agent mı → `NotAgent` (`agent` alanındaki `constraint`; `has_one` ile aynı
   kontrol, ama `has_one` Anchor'da `constraint`'ten önce çalıştığı için 1. adımın önüne geçerdi)
3. Alıcı Treasury'nin kendisi olamaz → `InvalidRecipient` (`recipient` alanındaki `constraint`)
4. `amount > 0` → `InvalidAmount`
5. `amount <= per_tx_limit` → `OverTxLimit`
6. 24 saat geçtiyse günlük sayacı sıfırla (`Clock::get()`, `checked_sub`)
7. `spent_today + amount <= daily_limit`, `checked_add` ile → `OverDailyLimit`
8. Alıcı allowlist'te değilse firewall signer **veya** owner ek imzası şart → `CosignRequired`
9. Ödeme sonrası Treasury rent tabanının altına düşmemeli → `InsufficientFunds`
10. SOL'ü Treasury'den doğrudan lamport taşıyarak gönder, sayacı güncelle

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
- Test keypair'leri `keys/` klasöründe (gitignore'da): `agent`, `firewall`, `test-merchant`
  (`firewall/scripts/setup-devnet.ts` üretir).
- **Anahtar ayrımı:** sahibin cüzdanı (`~/.config/solana/id.json`, `OWNER_KEYPAIR_PATH`) sadece
  sahip araçlarında (`firewall/scripts/setup-devnet.ts`, `sign-approval.ts`, `sign-instruction.ts`) kullanılır. Ajan
  kodu bu dosyaya hiçbir şekilde erişmez; ajan yalnızca `AGENT_KEYPAIR_PATH`'i bilir. Firewall
  sunucusu yalnızca `FIREWALL_KEYPAIR_PATH`'i kullanır. `firewall/test/key-isolation.test.ts`
  `firewall/src` ve `agent/` için bunu denetler.
- Adres defterine yalnızca anahtarı bizde olan (ya da gerçek sahibi bilinen) adresler girer.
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
