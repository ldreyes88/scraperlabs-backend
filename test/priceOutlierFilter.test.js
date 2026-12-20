// test/priceOutlierFilter.test.js
const assert = require('assert');
const {
  computeMedian,
  evaluatePriceAgainstAnchor,
  filterPriceOutliers
} = require('../src/utils/PriceOutlierFilter');

// 1. Mediana robusta frente a un outlier extremo bajo (caso real S25 Ultra Alkomprar)
const s25Offers = [
  { marketplace: 'Alkomprar', currentPrice: 229789 },
  { marketplace: 'Éxito', currentPrice: 3265900 },
  { marketplace: 'Falabella', currentPrice: 3299900 },
  { marketplace: 'Alkosto', currentPrice: 3499900 }
];

const res1 = filterPriceOutliers(s25Offers);
assert.strictEqual(res1.stats.applied, true);
assert.strictEqual(res1.stats.anchorType, 'peer_median');
assert.strictEqual(res1.valid.length, 3, 'Debe conservar las 3 tiendas válidas');
assert.strictEqual(res1.discarded.length, 1, 'Debe descartar el outlier de Alkomprar');
assert.strictEqual(res1.discarded[0].marketplace, 'Alkomprar');
assert.strictEqual(res1.discarded[0].outlierDirection, 'low');

// 2. Descarta también outliers altos extremos (>250% de la mediana)
const highOutlierOffers = [
  { marketplace: 'Store A', currentPrice: 3200000 },
  { marketplace: 'Store B', currentPrice: 3300000 },
  { marketplace: 'Store C', currentPrice: 3400000 },
  { marketplace: 'Store D', currentPrice: 9900000 }
];
const res2 = filterPriceOutliers(highOutlierOffers);
assert.strictEqual(res2.valid.length, 3);
assert.strictEqual(res2.discarded.length, 1);
assert.strictEqual(res2.discarded[0].marketplace, 'Store D');
assert.strictEqual(res2.discarded[0].outlierDirection, 'high');

// 3. Una oferta legítima con 45% de descuento (ratio 0.55) NO debe descartarse
const legitPromoOffers = [
  { marketplace: 'Promo', currentPrice: 1800000 },
  { marketplace: 'Store B', currentPrice: 3200000 },
  { marketplace: 'Store C', currentPrice: 3300000 }
];
const res3 = filterPriceOutliers(legitPromoOffers);
assert.strictEqual(res3.valid.length, 3);
assert.strictEqual(res3.discarded.length, 0);

// 4. Con menos de minSamples (2 tiendas) sin referencePrice no descarta a ciegas
const twoOffers = [
  { marketplace: 'Alkomprar', currentPrice: 229789 },
  { marketplace: 'Éxito', currentPrice: 3265900 }
];
const res4 = filterPriceOutliers(twoOffers);
assert.strictEqual(res4.stats.applied, false);
assert.strictEqual(res4.valid.length, 2);

// 5. Con referencePrice sí descarta aunque solo haya 1 o 2 tiendas
const res5 = filterPriceOutliers(twoOffers, { referencePrice: 3265900 });
assert.strictEqual(res5.stats.applied, true);
assert.strictEqual(res5.stats.anchorType, 'reference_price');
assert.strictEqual(res5.valid.length, 1);
assert.strictEqual(res5.discarded[0].marketplace, 'Alkomprar');

// 6. Evaluación directa de un precio individual contra ancla
assert.strictEqual(computeMedian([3265900, 3299900, 3499900]), 3299900);
const singleCheck = evaluatePriceAgainstAnchor(229789, 3265900);
assert.strictEqual(singleCheck.isOutlier, true);
assert.strictEqual(singleCheck.direction, 'low');

console.log('✅ All PriceOutlierFilter tests passed!');
