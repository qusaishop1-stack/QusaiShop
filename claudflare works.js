const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const FIREBASE_PROJECT_ID = "laithstore";

async function verifyFirebaseToken(idToken) {
  try {
    const [headerEncoded, payloadEncoded, signatureEncoded] = idToken.split(".");
    if (!headerEncoded || !payloadEncoded || !signatureEncoded) {
      console.log("❌ JWT format invalid");
      throw new Error("Invalid JWT format");
    }

    const header = JSON.parse(atob(headerEncoded));
    const payload = JSON.parse(atob(payloadEncoded));
    const signature = Uint8Array.from(
      atob(signatureEncoded.replace(/-/g, "+").replace(/_/g, "/")),
      c => c.charCodeAt(0)
    );

    console.log("🧾 JWT Header:", header);
    console.log("📦 JWT Payload:", payload);

    const jwksRes = await fetch(JWKS_URL);
    const { keys } = await jwksRes.json();
    const jwk = keys.find(k => k.kid === header.kid);

    if (!jwk) {
      console.log("❌ No matching JWK found for kid:", header.kid);
      throw new Error("JWK not found");
    }

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signature,
      new TextEncoder().encode(`${headerEncoded}.${payloadEncoded}`)
    );

    if (!valid) {
      console.log("❌ Token signature is invalid");
      throw new Error("Invalid token signature");
    }

    // تحقق من المطابقات المطلوبة من Firebase
    const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
    if (payload.iss !== expectedIssuer) {
      console.log("❌ Invalid issuer. Expected:", expectedIssuer, "Got:", payload.iss);
      throw new Error("Invalid issuer");
    }

    if (payload.aud !== FIREBASE_PROJECT_ID) {
      console.log("❌ Invalid audience. Expected:", FIREBASE_PROJECT_ID, "Got:", payload.aud);
      throw new Error("Invalid audience");
    }

    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) {
      console.log("❌ Token expired. Exp:", payload.exp, "Now:", now);
      throw new Error("Token expired");
    }

    console.log("✅ Token is valid for user:", payload.user_id);
    return payload;

  } catch (error) {
    console.log("❌ Error in verifyFirebaseToken:", error.message);
    throw error;
  }
}



function generateOrderCode() {
  return 'ORD' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase();
}

async function generateJWT(clientEmail, privateKeyPEM) {
  const header = { alg: "RS256", typ: "JWT" };
  const issuedAt = Math.floor(Date.now() / 1000);
  const payload = {
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    exp: issuedAt + 3600,
    iat: issuedAt
  };

  const base64url = (obj) =>
    btoa(JSON.stringify(obj)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  const toSign = `${base64url(header)}.${base64url(payload)}`;

  const keyBuffer = pemToArrayBuffer(privateKeyPEM);
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, new TextEncoder().encode(toSign));
  const signatureBase64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  return `${toSign}.${signatureBase64}`;
}

function pemToArrayBuffer(pem) {
  // ✅ إزالة أي أسطر رأس أو نهاية، واستبدال \\n بـ \n فقط إذا كانت قادمة من JSON
  const cleanedPem = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\r?\n|\r/g, "")           // إزالة كل الأسطر
    .replace(/\\n/g, "");               // احتياطيًا، لو فيها \n حرفيًا

  // ✅ تحقق أن السلسلة صالحة للتشفير base64
  const base64 = cleanedPem.trim();
  try {
    const binaryString = atob(base64);
    const buffer = new ArrayBuffer(binaryString.length);
    const view = new Uint8Array(buffer);
    for (let i = 0; i < binaryString.length; i++) {
      view[i] = binaryString.charCodeAt(i);
    }
    return buffer;
  } catch (e) {
    console.log("❌ atob() فشل. المفتاح ربما ليس base64:", base64.slice(0, 50));
    throw e;
  }
}

export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
    }
    
    const authHeader = request.headers.get("Authorization");
    
    // ✅ إذا لم يوجد Authorization → اعتبره طلب تسعير فقط
    if (!authHeader) {
      try {
        const { offers } = await request.json();
    
        const PRICE_LIST = {
          topup: {
            "110": 0.7,
            "340": 3,
            "570": 4.7,
            "1024": 8.5,
            "1166": 9.2,
            "2000": 15.9,
            "2400": 17.5,
            "5000": 35.9,
            "10000": 70.06,
            "20000": 139.76
          },
          memberships: {
            "عضوية أسبوعية": 2,
            "عضوية شهرية": 6.74,
            "البويا باس": 3
          }
        };
    
        let total = 0;
        let breakdown = "";
    
        for (const offer of offers) {
          let price = 0;
    
          if (offer.type === "topup" && offer.jewels) {
            price = PRICE_LIST.topup[offer.jewels] || 0;
            breakdown += `• ${offer.jewels} جوهرة: ${price.toFixed(2)} $\n`;
          }
    
          if (offer.type === "membership" && offer.offerName) {
            price = PRICE_LIST.memberships[offer.offerName] || 0;
            breakdown += `• ${offer.offerName}: ${price.toFixed(2)} $\n`;
          }
    
          total += price;
        }
    
        return new Response(JSON.stringify({ total: total.toFixed(2), breakdown }), {
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
    
      } catch (err) {
        return new Response(JSON.stringify({ error: "فشل في معالجة العروض" }), {
          status: 400,
          headers: corsHeaders
        });
      }
    }
    
    
    try {
      const authHeader = request.headers.get("Authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return new Response(JSON.stringify({ error: "مطلوب تسجيل الدخول" }), { status: 401, headers: corsHeaders });
      }

      const idToken = authHeader.replace("Bearer ", "").trim();
      const decoded = await verifyFirebaseToken(idToken);
      const uid = decoded.user_id;

      const { playerId, offers, currency, currentUrl } = await request.json();

      // ✅ إعادة حساب السعر داخل الباك‌إند لمنع التلاعب
      const PRICE_LIST = {
        topup: {
          "110": 0.7,
          "340": 3,
          "570": 4.7,
          "1024": 8.5,
          "1166": 9.2,
          "2000": 15.9,
          "2400": 17.5,
          "5000": 35.9,
          "10000": 70.06,
          "20000": 139.76
        },
        memberships: {
          "عضوية أسبوعية": 2,
          "عضوية شهرية": 6.74,
          "البويا باس": 3
        }
      };
      
      let totalCost = 0;
      let breakdown = "";
      
      for (const offer of offers) {
        let price = 0;
      
        if (offer.type === "topup" && offer.jewels) {
          price = PRICE_LIST.topup[offer.jewels] || 0;
          breakdown += `• ${offer.jewels} جوهرة: ${price.toFixed(2)} $\n`;
        }
      
        if (offer.type === "membership" && offer.offerName) {
          price = PRICE_LIST.memberships[offer.offerName] || 0;
          breakdown += `• ${offer.offerName}: ${price.toFixed(2)} $\n`;
        }
      
        totalCost += price;
      }
      

      const jwt = await generateJWT(env.FIREBASE_CLIENT_EMAIL, env.PRIVATE_KEY_PEM);
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: jwt
        })
      });

      const { access_token } = await tokenRes.json();

      const userUrl = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/users/${uid}`;
      const userRes = await fetch(userUrl, {
        headers: { Authorization: `Bearer ${access_token}` }
      });
      if (!userRes.ok) return new Response("User not found", { status: 404, headers: corsHeaders });
      const userData = await userRes.json();

      const balance = parseFloat(userData.fields?.balance?.doubleValue || 0);
      if (balance < totalCost) {
        return new Response(JSON.stringify({ error: "رصيد غير كافٍ" }), { status: 400, headers: corsHeaders });
      }

      const newBalance = balance - totalCost;
      const name = userData.fields?.username?.stringValue || "غير معروف";
      const whatsapp = userData.fields?.phone?.stringValue || "";
      const whatsappLink = `https://wa.me/${whatsapp.replace(/^\+/, "")}`;

      await fetch(userUrl + `?updateMask.fieldPaths=balance`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fields: { balance: { doubleValue: newBalance } } })
      });

      const orderCode = generateOrderCode();
      const orderUrl = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/orders?documentId=${orderCode}`;
      await fetch(orderUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          fields: {
            code: { stringValue: orderCode },
            userId: { stringValue: uid }
          }
        })
      });

      const publicDocUrl = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/orders/${orderCode}/public?documentId=main`;
      await fetch(publicDocUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          fields: {
            playerId: { stringValue: playerId },
            "العروض": { stringValue: breakdown },
            total: { stringValue: `${totalCost.toFixed(2)} ${currency}` },
            status: { stringValue: "قيد الانتظار" },
            timestamp: { stringValue: new Date().toISOString() }
          }
        })
      });

      const privateDocUrl = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/orders/${orderCode}/private?documentId=main`;
      await fetch(privateDocUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          fields: {
            name: { stringValue: name },
            whatsapp: { stringValue: whatsapp },
            whatsappLink: { stringValue: whatsappLink },
            balanceBefore: { doubleValue: balance },
            balanceAfter: { doubleValue: newBalance }
          }
        })
      });

      const msg = `طلب فري فاير جديد 🔔
      كود الطلب 🆔: ${orderCode}
      معرف اللاعب 🎮: ${playerId}
      العروض 🎁:
      ${breakdown}
      الاسم 👤: ${name}
      الرصيد 💰: ${balance.toFixed(2)} ← ${newBalance.toFixed(2)}`;
      
      
      const inlineKeyboard = {
        inline_keyboard: [
          [{ text: "📦 تم الشحن", callback_data: `done_${orderCode}` },
           { text: "❌ رفض", callback_data: `reject_${orderCode}` }]
        ]
      };

      await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: msg, reply_markup: inlineKeyboard })
      });

      return new Response(JSON.stringify({ success: true, orderCode }), {
        status: 200,
        headers: corsHeaders
      });

    } catch (error) {
      console.error("Internal error:", error);
      return new Response(JSON.stringify({ error: "خطأ داخلي أو فشل في التحقق من الهوية" }), {
        status: 500,
        headers: corsHeaders
      });
    }
  }
};
