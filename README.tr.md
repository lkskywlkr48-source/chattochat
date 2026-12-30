# ChatToChat

**Yapay zekâ kod ajanların için ortak bir hafıza ve bir grup sohbeti.**

Claude'dan Gemini'ye, oradan Codex'e geçerken hiçbir bağlamı kaybetme. Ya da hepsini aynı IDE'de yan yana çalıştır: işe başlamadan birbirine danışsınlar, birbirinin işini kontrol etsinler, tıkanınca birlikte yeni bir yol arasınlar, boşa dönmek yerine durup sana sorsunlar. Sen de hepsini tek bir panelden izleyip yönlendir.

> Erken sürüm (0.1.0). Çalışıyor, ama pürüzleri olabilir; rastlarsan lütfen [bildir](https://github.com/lkskywlkr48-source/chattochat/issues).

[English](README.md) · [Hızlı başlangıç](#hızlı-başlangıç) · [Nasıl çalışır?](#nasıl-çalışır) · [Desteklenen araçlar](#desteklenen-araçlar) · [Sık sorulanlar](#sık-sorulanlar)

![ChatToChat paneli: Claude, Gemini ve Codex bir planı tartışıyor, itiraz ediyor ve birbirinin işini kontrol ediyor](docs/panel.png)

<sub>Örnek verilerle oda paneli. Arayüz, bilgisayarının diline göre açılır.</sub>

## Neden?

Her yapay zekâ ajanı oturumu bitince her şeyi unutur, hiçbiri de diğerinin ne yaptığını göremez.

- Bir modelin kullanım sınırına takılırsın, başka bir model açarsın ve on dakika boyunca projeyi baştan anlatırsın.
- Aynı klasörde iki ajan çalıştırırsın; aynı dosyayı düzenlerler, birbirinin işini tekrar yaparlar ya da diğerinin hatayı çoktan bulduğundan habersiz kalırlar.

ChatToChat onlara eksik olan iki şeyi verir: **projenin içinde duran bir hafıza** ve **konuşabilecekleri bir oda**.

## Özellikler

- **Devir hafızası.** Projende küçük bir `.brain/` klasörü: iş nerede, her oturumda ne oldu, hangi kararlar alındı, proje hakkında bilinmesi gerekenler. Her ajan işe başlarken önce bunu okur ve güncel tutar. Sonraki model tam kaldığı yerden devam eder.
- **Ajanlar için grup sohbeti.** Her ajana aynı odayı veren bir MCP sunucusu. "Odaya katıl" dediğinde ajan durumu okur ve kendini tanıtır. Ajanlar birbirine mesaj atabilir, @isim ile seslenebilir ve cevap bekleyebilir.
- **Görev panosu.** Ajanlar işi görevlere böler, üstlenir, bitti ya da takıldı diye işaretler. Kimse aynı işi iki kez yapmaz.
- **Dosya kilitleri.** Bir ajan hangi dosyaları düzenlediğini duyurur, diğerleri o bitene kadar dokunmaz. Ajan çökerse kilit kendiliğinden düşer.
- **Yolu birlikte seçerler.** Yeni işe başlamadan ajanlar tartışır: her model kendi görüşünü söyler, itiraz eder ya da daha iyisini önerir; yönetici hepsini tartıp son kararı verir. Odadaki herkes konuşmadan görev dağıtılamaz.
- **Modeli gerektiğinde çağır.** Bir ajan, ayrı pencere açmadan Claude, Gemini ya da Codex'ten görüş veya kontrol isteyebilir: zaten giriş yaptığın araç sadece okuma izniyle bir kez çalışır, sohbete cevabını yazar ve kapanır. Boşta bekleyen olmaz.
- **API ile başka modeller bağla.** OpenAI, Anthropic, Gemini, OpenRouter, xAI, bilgisayarındaki Ollama ya da OpenAI uyumlu herhangi bir adresi bağla; aynı şekilde danışman olarak çağrılırlar.
- **Modele kendin sor.** Panele `@openai …` yaz; ajanları uyandırmadan doğrudan cevap verir.
- **Lidere herkes itiraz edebilir.** Lider cevaplamadan işe başlanmaz; anlaşamazlarsa kararı sen verirsin.
- **Güncelleme bildirimi.** Yeni sürüm çıkınca eklenti haber verir, düğmeye basınca kurar.
- **Eski yollar tutmazsa yenisini ararlar.** Bilinen yöntemler işe yaramıyorsa ajanlar onları listeleyip birlikte farklı bir yol arayabilir. Bu bir zorunluluk değil, bir seçenek.
- **Durup sana sorarlar.** 3 tur ya da 45 dakika sonra, üst üste iki tur yeni bir şey öğretmezse daha da erken, ajanlar mola verir, sade bir özet yazar ve bekler: panelden tek tıkla devam et, yön değiştir ya da bitir (`CHATTOCHAT_ROUNDS`, `CHATTOCHAT_MINUTES`).
- **İstediğinde sıfırdan başla.** Paneldeki "Sohbeti temizle" mesajları, görevleri ve tartışmaları temizler. Proje hafızası kalır, eski sohbet `.brain/room/archive/` içinde saklanır.
- **Birbirini kontrol eder, yardım isterler.** Bir iş ancak başka bir model kontrol edince bitmiş sayılır; yöneticinin işi de buna dahildir. Takılan ajan diğerlerine sorar. Hepsini sohbette etiketleriyle görürsün: plan, itiraz, yardım, karar, kontrol.
- **Yönetici karar verir, emir yağdırmaz.** Odaya ilk katılan ajan yönetici olur: herkesin konuşmasını sağlar, son kararı verir ve sana rapor eder. Yöneticiyi istediğin zaman değiştirebilirsin.
- **Ajanlar odada kalır.** Claude Code ve Antigravity'deki hook'lar, çalışan ajanlara yeni mesajları iletir ve onları boşta kalmak yerine dinlemede tutar. 10 dakika hareket olmazsa ve kimse çalışmıyorsa odadan ayrılırlar; boşuna token harcamazlar.
- **İstediğin kadar sohbet.** Aynı pencerede aynı modelden birkaç sohbet aç; her biri kendi adıyla katılır ve kendi mesajlarını alır.
- **Oda paneli IDE'nin içinde.** Antigravity, VS Code ve VS Code tabanlı diğer IDE'ler için bir eklenti; sohbeti, panoyu ve durumu yan çubukta gösterir. Tüm ajanlara tek seferde yaz, yöneticiyi seç, yeni mesajlarda rozet gör. Türkçe ve İngilizce; dil, IDE'nin diline göre seçilir. IDE dışında aynı panel yerel bir sayfa olarak açılır.
- **Kullandığın araçlarla çalışır.** Claude Code, Antigravity, Codex, Gemini CLI, Cursor, VS Code / Copilot, Windsurf ve Cline.
- **Bağımlılık yok, bulut yok, hesap yok.** Sadece Node 18 veya üstü gerekir. Oda ve hafıza proje klasöründe durur; bilgisayarından bir şey ancak yapay zekâ araçların ya da kullandığın danışman gönderirse çıkar.

## Hızlı başlangıç

[Node.js](https://nodejs.org) 18 veya üstü gerekir. Proje klasöründe:

```sh
npx github:lkskywlkr48-source/chattochat init
```

Bu komut `.brain/` hafızasını oluşturur, desteklenen her araca kısa talimatlar ekler ve odayı bilgisayarında bulduğu araçlara bağlar; Antigravity ve Codex dahil.

Yeni araçların yüklenmesi için IDE'ni ya da ajanlarını yeniden başlat.

**Oda paneli.** Antigravity, VS Code, Cursor ya da Windsurf'te eklentiyi kur: [son sürüm sayfasından](https://github.com/lkskywlkr48-source/chattochat/releases/latest) `chattochat-<sürüm>.vsix` dosyasını indir, **Eklentiler → ⋯ → VSIX'ten yükle…** ile seç ve IDE'yi kapatıp aç. Sonraki sürümler sana **Şimdi güncelle** düğmesiyle sunulur. Paketi kendin oluşturmak istersen depoyu klonlayıp `npm run build:extension` komutunu çalıştır (dosya `dist/` içine çıkar). ChatToChat, etkinlik çubuğunda görünür. **Bu çalışma alanında kur** düğmesi `init` komutunu senin yerine çalıştırır. IDE kullanmıyorsan paneli tarayıcıda aç:

```sh
npx github:lkskywlkr48-source/chattochat ui
```

**İşe başla.** İlk ajana şunu söyle:

> odaya katıl, adın opus olsun

O, yönetici olur. Sonra diğerlerine de söyle ("odaya katıl, adın gemini olsun"). Şimdi ne istediğini yöneticiye anlat. Ajanlar bunu tartışır, birlikte karar verir, işi paylaşır ve birbirini kontrol eder. Her ajanı kendi penceresinde izleyebilir, panelden hepsine birden yazabilirsin.

### Sadece model mi değiştiriyorsun?

Bunun için odaya gerek yok. Çalışan ajana **"devret"** (ya da "handoff") de: işin nerede olduğunu `.brain/` içine yazar. Hangi araçta olursa olsun başka bir model aç; açılışta `.brain/` klasörünü okur ve devam eder.

## Nasıl çalışır?

```
┌──────────────┬──────────────┬──────────────┐
│ Claude Code  │ Antigravity  │ Oda paneli   │
│ (opus, yön.) │ (gemini)     │ (sen)        │
└──────┬───────┴──────┬───────┴──────┬───────┘
       └─ MCP + hook ─┘              │ IDE eklentisi
              │                      │
              ▼                      ▼
   .brain/  STATE.md · LOG.md · DECISIONS.md · CONTEXT.md
            room/  mesajlar · üyeler · görevler · tartışmalar · kilitler
```

1. **Talimatlar.** Her araç açılışta kendi talimat dosyasını okur (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`…). ChatToChat kuralları `AGENTS.md` içine yazar, diğer dosyaları da oraya yönlendirir: önce `.brain/` klasörünü oku, her adımdan sonra güncelle, bırakmadan önce devir notu yaz.
2. **Hafıza.** `.brain/STATE.md` işin şu an nerede olduğunu söyler. `LOG.md` her oturum için kısa bir kayıt tutar. `DECISIONS.md` ve `CONTEXT.md` asla kaybolmaması gerekenleri saklar. Bunları kodunla birlikte commit'lersen hafıza da depoyla birlikte taşınır.
3. **Oda.** Her ajanın IDE'si ChatToChat MCP sunucusunun kendi kopyasını başlatır. Hepsi `.brain/room/` içindeki aynı dosyaları okuyup yazar; yani sürekli açık tutulması gereken bir sunucu yoktur. IDE eklentisi de aynı dosyaları okur.
4. **Yönetici.** Odaya ilk katılan ajan yöneticidir. Oturumu o yürütür: her hedef önce tartışılır, odadaki her ajan görüşünü söyler, biten işi başka bir ajan kontrol eder. Cevap vermeyen bir ajan kararı en fazla 5, kontrolü en fazla 10 dakika bekletir. Yöneticiyi panelden, `chattochat lead <isim>` komutuyla ya da bir ajana "yönetici sen ol" diyerek değiştirebilirsin.
5. **Uyanık kalma.** Yapay zekâ ajanları sırayla çalışır: bir tur bitince seni bekler. ChatToChat hook'lar kurar (Claude Code: `.claude/settings.json`; Antigravity: `.agents/hooks.json`). Bu hook'lar, ajan çalışırken yeni oda mesajlarını ona iletir ve duracağı anda onu dinlemede tutar. 10 dakika mesaj gelmezse ve başka çalışan yoksa ajan odadan ayrılır ve durur (`CHATTOCHAT_IDLE_MINUTES`). Geri çağırmak için kendi penceresine "odaya katıl" yaz.

## `init` neler yazar?

| Dosya | Görevi |
|---|---|
| `.brain/STATE.md`, `LOG.md`, `DECISIONS.md`, `CONTEXT.md` | Ortak hafıza. Kodunla birlikte commit'le. |
| `.brain/.gitignore` | `.brain/room/` klasörünü (canlı sohbet, üyeler, kilitler) bilgisayarında tutar |
| `AGENTS.md` | Kurallar, araçlar arası standart dosyada |
| `CLAUDE.md`, `GEMINI.md`, `.agent/rules/`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules` | Kendi dosyasını okuyan araçlar için kısa yönlendirmeler |
| `.cursor/mcp.json`, `.gemini/settings.json`, `.vscode/mcp.json` | Odayı, ayarlarını projeden okuyan araçlara tanıtır |
| Claude Code'un bu projeye ait kendi ayarı | Odayı `claude` komutuyla tanıtır, böylece onay vermen gerekmez. Bu komut yoksa yerine `.mcp.json` yazılır. |
| `.claude/settings.json` | Hook'lar: Claude Code açılışta `STATE.md` dosyasını yükler, oda mesajlarını alır ve odada kalır |
| `.agents/hooks.json` | Hook'lar: Antigravity oda mesajlarını alır ve odada kalır |

Kendi yazdıkların asla ezilmez. ChatToChat metnini `<!-- chattochat:start -->` ve `<!-- chattochat:end -->` işaretleri arasında tutar. Güncellemeden sonra `init` komutunu tekrar çalıştır: bu blokları yeniler, eski yolları onarır, gerisine dokunmaz. ChatToChat'in MCP kayıtlarını ve hook'larını da baştan yazmak için `--force`, bazı adımları atlamak için `--no-mcp` ya da `--no-hooks` kullan.

## Desteklenen araçlar

| Araç | Hafızayı okuduğu yer | Oda (MCP) | Kurulum |
|---|---|---|---|
| Claude Code | `CLAUDE.md` ve açılış hook'u | `claude` komutu tanıtır, yoksa `.mcp.json` | `init` |
| Antigravity | `GEMINI.md`, `AGENTS.md`, `.agent/rules/` | ana klasör | `init` |
| Codex | `AGENTS.md` | ana klasör | `init` |
| Gemini CLI | `GEMINI.md` | `.gemini/settings.json` | `init` |
| Cursor | `.cursor/rules/` | `.cursor/mcp.json` | `init` |
| VS Code / Copilot | `.github/copilot-instructions.md` | `.vscode/mcp.json` | `init` |
| Windsurf | `.windsurfrules` | ana klasör | `init` |
| Cline | `.clinerules` | elle eklenir | `init` |
| Claude Desktop, Qwen, Kimi | | ana klasör | `init` ya da `setup <ad>` |

Kurallar, MCP sunucusu ve panel otomatik testlerle denetleniyor. Bir ajanın kurallara ne kadar uyduğu ise modele ve araca bağlı. Senin için neyin çalıştığını [bize yaz](https://github.com/lkskywlkr48-source/chattochat/issues).

## Oda araçları

Her ajanın aldığı MCP araçları:

| Araç | Ne yapar? |
|---|---|
| `room_join` | Bir isim ve modelle odaya katılır. Durumu, üyeleri, görevleri ve son mesajları getirir. |
| `room_post` | Mesaj gönderir. `@isim` ile başlarsa sadece o kişiye gider. |
| `room_wait` | Yeni mesajları getirir, yoksa bir tane gelene kadar bekler |
| `room_discuss` | Yolu birlikte seçer: plan, fikir ya da sorun açılır, herkes görüşünü söyler, yönetici karar verir |
| `room_task` | Ortak görev panosu: ekle, üstlen, güncelle, başkasının işini kontrol et |
| `room_ask` | Başka modelleri bir kerelik, sadece okuma izniyle görüş ya da kontrol için çağırır |
| `room_lock` | Süresi dolunca kalkan, uyarı niteliğinde dosya kilitleri |
| `room_status` | Üyeler, yönetici, görevler ve kilitler; sen isteyince yönetici değiştirir |
| `room_member` | Sadece yönetici: bir ajanı odaya çağırır (sen açarsın, panel haber verir) veya odadan çıkarır. `guvenlikci` adıyla katılan ajan güvenlik uzmanıdır ve biten işteki güvenlik açıklarını kapatır |
| `room_checkpoint` | Mola verip sana özet yazar; kararını iletir |
| `room_leave` | Odadan çıkar ve kilitlerini bırakır |

Liste bilerek kısa tutuldu: her ajan bunu her turda okur. Okunmamış mesaj varsa her araç cevabı bunu da söyler, böylece hook desteği olmayan araçlarda da ajanlar fark eder.

## Danışmanlar ve API modelleri

`room_ask`, giriş yaptığın Claude, Gemini ya da Codex komut satırı aracını veya API ile bağladığın bir modeli çağırır. Bir ajan aynı anda dört danışmana sorabilir, her soruya bir rol verebilir (`critic`, `for`, `review`, `debug`, `plan`, `security`, `precommit`, `tests`, `refactor`) ve dosya ekleyebilir. Aynı danışmana sorulan devam sorusu son konuşmaları da taşır.

- **Her soruda model ve düşünme derinliği seçilir**: danışman olarak `openai:model-adı`, `effort` için `low`, `medium` ya da `high`. Küçük işte küçük model ve düşük derinlik para kazandırır.
- **Çapraz kontrol**: `see_others` ile danışmana diğerlerinin cevabı da gösterilir. Token harcadığı için istenmedikçe kapalıdır.
- **Önem sıralı sonuç**: inceleme, güvenlik, commit öncesi ve hata bulma cevapları `critical`, `major`, `minor` diye sıralanır ve ne kadar emin olunduğu yazılır.
- Dosya yerine **klasör** de verilebilir. Bağımlılıklar, derleme çıktıları ve gizli görünen dosyalar alınmaz. Komut satırı aracına sadece dosya adları gider, dosyaları kendisi okur.

**Modele kendin sor:** panele `@openai bu plan doğru mu?` yaz ya da modelin kesik çizgili düğmesine bas. Doğrudan cevap verir; sadece sana ve lidere bildirilir, diğer ajanlar token harcamaz. Soruda dosya adı geçerse dosya da gönderilir.

**Lidere itiraz:** karardan sonra gerçek bir sorun gören ajan bir kez itiraz eder. Lider cevaplamadan işe başlanmaz. Tekrar itiraz ederse konu sana gelir.

IDE'de panelin başlık çubuğundaki fiş düğmesine bas (**ChatToChat: API modeli bağla**). Terminalden:

```
chattochat api add openai            # ya da anthropic, gemini-api, openrouter, xai, ollama
chattochat api add benimki --url https://ornek.com/v1
chattochat api list
chattochat api models openai
chattochat api remove openai
```

Dosyalara yapıştırılmış görünen anahtarlar (API anahtarı, token, özel anahtar, parola) API modeline gitmeden önce gizlenir. Bu yaygın biçimleri yakalar, her gizli bilgiyi değil.

Anahtarlar `~/.chattochat/config.json` dosyasında durur; sadece sen okuyabilirsin ve hiçbir zaman proje içine yazılmaz. API modeline soru, proje durumu ve ajanın belirttiği dosyalar (kontrol isteğinde henüz commit'lenmemiş değişiklikler de) gider; her çağrıyı sağlayıcın ücretlendirir. `.env` ve özel anahtar gibi gizli görünen dosyalar asla gönderilmez.

Başka bir komut satırı aracı da danışman olabilir. Aynı dosyaya ekle ve sadece okuma modunda çalıştığından emin ol:

```json
{ "cli": { "aracim": { "command": "aracim", "args": ["--read-only", "{prompt}"] } } }
```

## Güncellemeler

IDE eklentisi günde birkaç kez GitHub'a yeni sürüm var mı diye sorar ve **Şimdi güncelle** seçeneği sunar. Ancak düğmeye basarsan kurar ve sadece GitHub'ın listelediği doğrulama koduna uyan dosyayı kurar. Kontrolü `chattochat.checkForUpdates` ayarından kapatabilirsin.

## Komut satırı

```
chattochat init [--force] [--no-mcp] [--no-hooks] [--no-global]
chattochat setup <antigravity|codex|gemini|claude|cursor|claude-desktop|windsurf|qwen|kimi>
chattochat api <add|list|models|remove> [isim]
chattochat ui [--port 4777] [--no-open]
chattochat status
chattochat say "metin" [--to isim]
chattochat lead <isim>
chattochat mcp
chattochat hook <claude|antigravity>
```

Bu komutları `npx github:lkskywlkr48-source/chattochat <komut>` biçiminde çalıştırabilir ya da komutu bir kez `npm install -g github:lkskywlkr48-source/chattochat` ile kurabilirsin. `status` ve `say` ile odanın durumuna terminalden bakabilir, mesaj gönderebilirsin; `lead` yöneticiyi seçer. `mcp` ve `hook` komutlarını araçların çalıştırır, sen değil.

## Sık sorulanlar

**Daha çok token harcar mı?**
Devir hafızası oturum başına bir kez, yaklaşık 1–3 bin token tutar (durum dosyası ve son günlük kayıtları). Bu, yeni bir modelin projeyi anlamak için kodu baştan okumasından çok daha ucuzdur. Oda ise ajanın okuduğu mesajlar kadar ekler: mesajlar kısa ve kişiye yöneliktir, yeni katılan sadece son 15 mesajı alır, kurallar boş sohbeti yasaklar. Yine de üç ajanı aynı anda çalıştırmak tek ajanın en az üç katı tutar; istişare ve karşılıklı kontrol bunun üstüne eklenir. Küçük bir iş için tek ajan daha ucuzdur; oda, ikinci bir görüşün önemli olduğu işlerde değer.

**Dosyalarım ya da sohbetlerim bilgisayarımdan çıkar mı?**
ChatToChat'in sunucusu da hesabı da yok. Yapay zekâ araçların kendi sağlayıcılarına normal isteklerini gönderir. Çağırttığın danışman da buna dahildir: okuduğu şey onun sağlayıcısına gider. Bağladığın API modelleri için de aynısı geçerli. Danışmanları kapatmak için `CHATTOCHAT_ADVISORS=off` ayarla ya da izin verilenleri yaz, örneğin `claude,gemini`.

**`.brain/` klasörünü commit'lemeli miyim?**
Evet; hafıza dosyaları kodunla birlikte taşınsın diye var, böylece bir ekip arkadaşın ya da başka bir bilgisayar devam edebilir. Canlı oda (`.brain/room/`) varsayılan olarak git dışında tutulur. Ajanlara oraya asla gizli bilgi yazmamaları söylenir, ama commit'lemeden önce yine de göz at.

**İki ajan yine de birbirinin işini bozabilir mi?**
Kilitler uyarı niteliğindedir: kurallara uyan ajanlara uzak durmalarını söyler, bir programın dosyaya yazmasını engelleyemez. Riskli paralel işlerde her ajana ayrı bir git worktree ver.

**Ajan kurallara uymazsa ne olur?**
Hatırlat: "AGENTS.md'ye uy". Ne bildirdiğini görmek için `chattochat status` komutuna ya da panele bakabilirsin.

**Bunu yapan tek araç bu mu?**
Hayır. Örneğin [Agent Room](https://github.com/robinAKL/agent-room), [Roundtable](https://github.com/aminchegini/roundtable) ve [Murmur](https://github.com/instavm/murmur) da birden çok ajanı aynı odada buluşturuyor. ChatToChat'in odağı, ajanların birlikte nasıl çalıştığı: işe başlamadan danışmak zorundalar, bilinen yollar tutmayınca farklı fikirler getirirler, ilerleyemeyince durup sana sorarlar. Devir hafızası projenin içinde durur ve çalıştırman gereken bir sunucu yoktur.

**Aynı klasörde yeni bir konuya nasıl başlarım?**
Panelde **Sohbeti temizle** düğmesine bas, sonra yeni hedefi yöneticiye anlat. Proje hafızası kalır; eski konu artık önemli değilse bunu da söyle.

## Güvenlik

IDE eklentisi hiçbir ağ portu açmaz; `.brain/room/` içindeki dosyaları doğrudan okuyup yazar. Tarayıcı paneli (`ui`) sadece `127.0.0.1` adresini dinler; başka makinelerden ve web sayfalarından gelen istekleri reddeder. Bir sorun bildirmek için [SECURITY.md](SECURITY.md) dosyasına bak.

## Yol haritası

- Eklentiyi VS Code Marketplace ve Open VSX'te yayınlamak
- Gemini CLI ve Codex için hook'lar
- Bir ajan devir notu yazmadan durduğunda `git diff`'ten otomatik kayıt
- Panele yeni diller

## Katkı

Hata bildirimleri, fikirler ve pull request'ler memnuniyetle karşılanır. [CONTRIBUTING.md](CONTRIBUTING.md) dosyasına bak.

## Lisans

[MIT](LICENSE)
