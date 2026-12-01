'use strict';
// "Çamur" görsel tespiti.
//
// ChatGPT bazen bulanık ara önizlemeyi ya da detayı erimiş, düşük çözünürlükten
// büyütülmüş gibi duran bir sonuç verir. Mutlak keskinlik puanı içerik türüne çok
// bağlıdır (sade bir logo da, sisli bir manzara da düşük çıkar), bu yüzden göreli
// bir ölçü kullanılır: görsel yarı çözünürlüğe indirilip geri büyütülür ve iki
// halin Laplace yanıtı karşılaştırılır. Gerçekten keskin bir görsel bu işlemde
// belirgin detay kaybeder (oran ≈ 1.1–2.5); zaten büyütülmüş/çamur bir görsel
// kaybedecek detayı olmadığından oran 1'in altında kalır. 55 gerçek ChatGPT görseli ve bulanıklaştırılmış
// kopyalarıyla ayarlandı; yanlış alarm vermemek önceliklidir.
//
// Saf fonksiyonlar: RGBA ya da BGRA ham piksel dizisiyle çalışır, test/ altında sınanır.

function luminance(pixels, n) {
  const gray = new Float32Array(n);
  const opaque = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    // Kanal sırası (RGBA/BGRA) önemsiz olsun diye R ve B eşit ağırlıkta.
    gray[i] = 0.25 * pixels[p] + 0.5 * pixels[p + 1] + 0.25 * pixels[p + 2];
    opaque[i] = pixels[p + 3] > 200 ? 1 : 0;
  }
  return { gray, opaque };
}

// |Laplace| dağılımının yüzdelikleri. Şeffaf bölgeler ve kenarları sayılmaz.
function lapStats(gray, opaque, width, height) {
  const hist = new Uint32Array(256);
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!opaque[i] || !opaque[i - 1] || !opaque[i + 1] || !opaque[i - width] || !opaque[i + width]) continue;
      const lap = Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width]);
      hist[Math.min(255, Math.round(lap))]++;
      count++;
    }
  }
  const pct = (q) => {
    if (!count) return 0;
    const target = count * q; let acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; }
    return 255;
  };
  return { p99: pct(0.99), samples: count };
}

// Mutlak keskinlik (geriye dönük ve testler için).
function sharpness(pixels, width, height) {
  const { gray, opaque } = luminance(pixels, width * height);
  return lapStats(gray, opaque, width, height);
}

// width/height: özgün boyut. pixels: ölçüm için (en fazla 1600 px genişliğe)
// küçültülmüş ham piksel; reblur: aynı karenin yarıya indirilip geri büyütülmüş
// hali (Electron nativeImage 'good' ile; eşikler bu örneklemeyle ayarlandı).
// sensitivity: 0 = bulanıklık ölçme, 100 = varsayılan, daha yüksek = daha seçici.
function assess({ width, height, pixels, reblur, sampleWidth, sampleHeight }, { sensitivity = 100, minSide = 640 } = {}) {
  const shortSide = Math.min(width, height);
  const reasons = [];
  if (minSide && shortSide < minSide) reasons.push(`düşük çözünürlük (${width}×${height})`);
  let score = 0; let ratio = 0;
  if (sensitivity > 0 && reblur) {
    const n = sampleWidth * sampleHeight;
    const { gray, opaque } = luminance(pixels, n);
    const base = lapStats(gray, opaque, sampleWidth, sampleHeight);
    if (base.samples >= 1000) {
      const re = lapStats(luminance(reblur, n).gray, opaque, sampleWidth, sampleHeight);
      score = base.p99;
      ratio = base.p99 / Math.max(1, re.p99);
      const k = sensitivity / 100;
      // Dokusuz (düz renk / gradyan) karelerde ölçü anlamsız: yalnız çok belirgin kayıpta karar ver.
      if (ratio < 0.75 * k || (ratio < 1.0 * k && base.p99 >= 12)) {
        reasons.push(`bulanık (detay oranı ${ratio.toFixed(2)})`);
      }
    }
  }
  return { score, ratio: +ratio.toFixed(3), shortSide, muddy: reasons.length > 0, reasons };
}

module.exports = { sharpness, assess };
