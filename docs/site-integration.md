# ربط الموقع/التطبيق بالداشبورد

الموقع بيبعت الأوردر JSON على `POST /api/orders` بتاع الداشبورد.

## 1) شكل الأوردر

```json
{
  "source": "site",
  "orderType": "app",
  "customer": {
    "name": "محمود السيد",
    "phone": "01098765432",
    "address": "شارع الجيش · برج النخيل · الدور ٣ · شقة ١٢",
    "notes": "من غير مخلل"
  },
  "lines": [
    {
      "name": "أورينتال تشيكن",
      "variant": "Rgular",
      "opt": "",
      "meal": false,
      "combo": [ { "name": "بيج كولا", "qty": 2 }, { "name": "بطاطس جبنة", "qty": 1 } ],
      "extras": [ { "name": "جبنة زيادة" } ],
      "notes": "حراقة",
      "qty": 2,
      "price": 195
    }
  ],
  "total": 550,
  "payment": ""
}
```

- **العنوان مطلوب** (المطعم بيوصّل بنفسه). لو وصل فاضي، الداشبورد بتنبه الكاشير إن الأوردر من غير عنوان.
- **مفيش** `zone` ولا `deliveryFee` ولا رسوم توصيل. لو اتبعتوا، السيرفر بيتجاهلهم.
- `price` في السطر = سعر الوحدة شامل الكومبو والإضافات.
- `total` اختياري: السيرفر بيحسبه من مجموع السطور لو مش موجود.

## 2) الرد

```json
{
  "ok": true,
  "id": "ord-...",
  "number": 12,
  "statusUrl": "/api/orders/ord-...",
  "statusPage": "/order-status.html?id=ord-..."
}
```

`statusPage` هو لينك صفحة حالة الأوردر للعميل (بتتحدث لوحدها). اعرضه للعميل بعد ما يطلب،
أو استخدم `statusUrl` في التطبيق نفسه.

## 3) الحالة للعميل

`GET /api/orders/<id>` → 

```json
{ "id": "ord-...", "number": 12, "status": "pending", "createdAt": "...", "decidedAt": null, "readyAt": null }
```

`status` واحد من: `pending` (مستني قرار) · `accepted` (بيتجهّز) · `ready` (جاهز) · `rejected` (اتلغى).

## 3.1) المطعم قافل الاستقبال؟

`GET /api/receiving` →

```json
{ "ok": true, "receiving": false, "state": "closed", "updatedAt": "...", "updatedBy": "dashboard",
  "message": "الخدمة مشغولة دلوقتي — المطعم مش بيستقبل أوردرات دلوقتي. جرّب تاني بعد شوية." }
```

لو `receiving: false`، اعرض للعميل «الخدمة مشغولة دلوقتي» وامنع الإرسال. ولو بعتّ أوردر برضه:

```
HTTP 409
{ "ok": false, "code": "RECEIVING_OFF", "reason": "closed", "receiving": false,
  "message": "الخدمة مشغولة دلوقتي — ..." }
```

`code` هو اللي تعتمد عليه في الكود (ثابت)، و`message` نص عربي جاهز للعرض.
الحالة بتتغيّر من الداشبورد على `POST /api/receiving` بجسم `{"receiving": true|false}`.

## 3.2) المنيو: أقسام وأصناف مقفولة

`GET /api/menu-state` → (عام، من غير كود)

```json
{ "ok": true, "sections": { "p1_fried_chicken_orange": true },
  "items": { "p1_fries-1": true }, "updatedAt": "...", "updatedBy": "dashboard" }
```

- `sections` و`items` مابات: المفتاح = id القسم/الصنف من `menu-data.js`، والقيمة `true` = **مقفول**.
- **قسم مقفول** = اشيله من قايمة الأقسام خالص (والأصناف اللي جواه مش بتتعرض).
- **صنف مقفول** = سيب مكانه، اعرض عليه **«غير متاح»**، وامنع الإضافة للسلة. ولو كان في سلة
  العميل، شيله. وشيله كمان من أي اختيار كومبو/زيادة مرتبط بيه (`itemId` في `comboOptions`).
- التحديث لايف: افتح `EventSource('/api/menu-stream')` (عام، من غير كود — بيبعت حالة المنيو
  والاستقبال بس، مفيش أوردرات). بيوصلك `hello` أول ما تتصل، وبعدها `menu` بجسم
  `{"sections": {...}, "items": {...}, "updatedAt": "...", "updatedBy": "..."}` أول ما الداشبورد
  يغيّر حاجة. ولو مش عامل stream، اسأل `GET /api/menu-state` كل ٢٠ ثانية.
- التغيير من الداشبورد: `POST /api/menu-state` بكود الحماية، بجسم
  `{"sectionId": "...", "off": true}` أو `{"itemId": "...", "off": true}`.

## 3.2.1) منطقة التوصيل والكوبون (الأوردر الجديد)

```json
POST /api/orders
{
  "customer": { "name": "…", "phone": "01…", "address": "…", "lat": 31.11, "lng": 30.94 },
  "zone": "z1",
  "coupon": "LOLO10",
  "lines": [ … ],
  "subtotal": 275
}
```

- `zone` = `id` المنطقة من `GET /api/zones` (أو اسمها). السيرفر بيحدد الدليفري منها.
- `coupon` اختياري — لو صح، الخصم بيتحسب على الأصناف بس.
- `lat`/`lng` اختياريين (زرار «استخدم موقعي» في التطبيق).
- السيرفر بيرجع **409** بـ`code: "OUTSIDE_HOURS"` لو الوقت بره ساعات العمل.

`GET /api/zones` →

```json
{ "ok": true, "zones": [ { "id": "z1", "name": "موقف طنطا", "fee": 35 }, … ] }
```

`POST /api/coupon/check` `{ "code": "LOLO10", "subtotal": 200 }` →
`{ "ok": true, "discount": 20, "message": "الخصم 20 ج.م" }` أو `{ "ok": false, "code": "MIN", "message": "…" }`.

## 3.3) رسوم الدليفري

`GET /api/config` (عام) →

```json
{ "ok": true, "deliveryFee": 25, "dayStartHour": 11, "dayEndHour": 4 }
```

- `deliveryFee` بتتحدد من الداشبورد (الإعدادات). لو الموقع بيبعت `deliveryFee` في جسم الأوردر،
  السيرفر بيستخدم اللي الموقع بعته؛ لو مش باعتها خالص، بياخد الرقم اللي في الإعدادات.
- الإجمالي في الأوردر = `subtotal` (الأصناف) + `deliveryFee`، والتقفيلات بتفصلهم عن بعض.

## 4) الكود اللي بيتضاف في الموقع

جنب دالة `orderText()` (حوالي سطر 1104 في `lolo-order-trial-v31.html`):

```js
var DASH_URL = "https://dash.lolo.com";   // لينك النفق أو السيرفر

function sendToDashboard() {
  var payload = {
    source: "site",
    orderType: "app",
    customer: {
      name: val("coName"),
      phone: digits(val("coPhone")),
      address: val("coAddr"),          // مطلوب
      notes: val("coNotes")
    },
    lines: CART.map(function (l) {
      return {
        name: l.nameAr,
        variant: l.variant || l.meatLabel || "",
        opt: l.opt || "",
        meal: !!l.meal,
        combo: (l.combo || []).map(function (c) { return { name: c.nameAr, qty: c.qty }; }),
        extras: (l.extras || []).map(function (e) { return { name: e.nameAr }; }),
        notes: l.notes || "",
        qty: l.qty,
        price: l.price
      };
    }),
    total: totals().total,
    payment: CFG.paymentMethod || "كاش عند التسليم"
  };
  return fetch(DASH_URL + "/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).then(function (r) {
    if (!r.ok) throw new Error("dashboard " + r.status);
    return r.json();
  });
}
```

وفي المكان اللي كان بيبعت الواتساب (حوالي سطر 1309). مفيش واتساب خلاص — `whatsappNumber` في الكونفيج
بقى `""`، فلو الإرسال فشل اعرض للعميل رسالة ورقم المطعم:

```js
sendToDashboard()
  .then(function (res) {
    LAST_ORDER = res;            // فيه number و statusPage
    // اعرض للعميل: "أوردرك #" + res.number + " وصل المطعم"
  })
  .catch(function () {
    // لو الداشبورد وقع: رسالة للعميل + رقم المطعم (مفيش واتساب)
    alert("مش قادرين نبعت أوردرك دلوقتي. كلم المطعم: 01020961090");
  });
```

## 5) ملاحظات

- الموقع لازم يبقى على **https**، ولينك الداشبورد كمان https (النفق بيعمل كده). المتصفح بيمنع أي إرسال
  من https لـ http.
- السيرفر بيفتح CORS (`Access-Control-Allow-Origin: *`)، فالإرسال من أي دومين شغال.
- لو السيرفر متشغّل بـ `DASHBOARD_TOKEN`، ده بيمنع القبول/الرفض من بره — **مش** بيمنع إرسال أوردر جديد.
  الإرسال لازم يفضل مفتوح عشان العميل يقدر يطلب.
- الأوردر بيتسجل على السيرفر الأول، فلو الداشبورد كان مقفول الأوردر مش بيضيع.
- «الداشبورد مقفولة» (الصفحة مش مفتوحة) ≠ «الاستقبال مقفول» (المطعم وقف الطلبات). الأول الأوردر بيتسجل
  ومستني، والتاني السيرفر بيرفض الأوردر بـ409 `RECEIVING_OFF`.
- بيانات المطعم (العنوان والرقم) في `menu-data.js` → `window.LOLO_CONFIG`: العنوان
  "كفر الشيخ · شارع مستشفى العبور · أمام قسم أول · بجوار بوابة City Club الرئيسية" والرقم **01020961090**.
  لو نسخة الموقع لسه فيها العنوان القديم أو رقم الواتساب، حدّثها بنفس القيم.


## الدفع (تحديث)

- `payment` بيتبعت فاضي `""` — طريقة الدفع بتتحدد بعد كده:
  `POST /api/orders/:id/payment` بجسم `{"method":"cash"|"instapay"|"vodafone"}`.
- صورة التحويل (اختياري): `POST /api/orders/:id/proof` بجسم `{ "dataUrl": "data:image/jpeg;base64,...", "name": "shot.png" }`
  — صور بس، والسيرفر بيتأكد من نوع الملف من بايتاته.
- تأكيد استلام المبلغ (الكاشير): `POST /api/orders/:id/paid`.
- أوردر انستا باي/فودافون كاش مينفعش يتحوّل `ready` قبل التأكيد (`409` + `PAYMENT_UNCONFIRMED`).
