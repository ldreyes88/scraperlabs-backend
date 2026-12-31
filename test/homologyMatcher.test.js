// test/homologyMatcher.test.js
const assert = require('assert');
const { calculateHomologyScore } = require('../src/utils/HomologyMatcher');
const { clusterHomologousOffers } = require('../src/utils/ProductClusterMatcher');

// ============================================================================
// 1. Caso real Screenshot 1: "juego de sala pequeño"
// ============================================================================
{
  const base = { name: 'juego de sala pequeño' };

  const goodSala = calculateHomologyScore(
    base,
    { name: 'Juego De Sala Cuero 3 2 1', currentPrice: 3819000 },
    { threshold: 30, openSearchThreshold: 30 }
  );
  assert.strictEqual(goodSala.isMatch, true, `Debe aceptar "Juego De Sala Cuero 3 2 1", obtuvo: ${JSON.stringify(goodSala)}`);
  assert.ok(goodSala.score >= 60, `Score esperado >= 60, obtuvo ${goodSala.score}`);

  const badToyKitchen = calculateHomologyScore(
    base,
    { name: 'Set de Juego MINI WORLD Cocina + 5 Cápsulas', currentPrice: 109945 },
    { threshold: 25, openSearchThreshold: 25 }
  );
  assert.strictEqual(badToyKitchen.isMatch, false, 'Debe rechazar juguete de cocina para "juego de sala pequeño"');
  assert.strictEqual(badToyKitchen.score, 0, `Score esperado 0, obtuvo ${badToyKitchen.score}`);

  // Incluso sin "mini world" en el título, solo coincidir "juego" sin "sala" debe ser rechazado
  const badGenericJuego = calculateHomologyScore(
    base,
    { name: 'Juego de Ollas Acero Inoxidable 12 Piezas', currentPrice: 189900 },
    { threshold: 25, openSearchThreshold: 25 }
  );
  assert.strictEqual(badGenericJuego.isMatch, false, 'Debe rechazar "Juego de Ollas" para "juego de sala pequeño"');
  assert.strictEqual(badGenericJuego.score, 0);
}

// ============================================================================
// 2. Caso real Screenshot 2: "Otro celulares mejor gama" / "celular gama media alta"
// ============================================================================
{
  for (const query of ['Otro celulares mejor gama', 'celular gama media alta']) {
    const base = { name: query };

    const goodHonor = calculateHomologyScore(
      base,
      { name: 'Celular HONOR X8d - 256GB - 4G - Gris - RAM 8GB - Batería 7000mAh', currentPrice: 1094050 },
      { threshold: 30, openSearchThreshold: 30 }
    );
    assert.strictEqual(goodHonor.isMatch, true, `Debe aceptar Celular HONOR para "${query}": ${JSON.stringify(goodHonor)}`);

    const goodSmartphone = calculateHomologyScore(
      base,
      { name: 'Smartphone Samsung Galaxy A55 5G 256GB Negro', currentPrice: 1599900 },
      { threshold: 30, openSearchThreshold: 30 }
    );
    assert.strictEqual(goodSmartphone.isMatch, true, `Debe aceptar Smartphone por sinónimo para "${query}"`);

    const badTrimmer = calculateHomologyScore(
      base,
      { name: 'Combo GAMA Recortadora + Trimmer de Hombre', currentPrice: 159900 },
      { threshold: 25, openSearchThreshold: 25 }
    );
    assert.strictEqual(badTrimmer.isMatch, false, `Debe rechazar recortadora GA.MA para "${query}"`);
    assert.strictEqual(badTrimmer.score, 0, `Score esperado 0 para recortadora GA.MA, obtuvo ${badTrimmer.score}`);
  }
}

// ============================================================================
// 3. No regresiones en matching exacto de catálogo / variantes / accesorios
// ============================================================================
{
  const s25Base = {
    name: 'Samsung Galaxy S25 Ultra 256GB Negro',
    brand: 'Samsung',
    price: 3299900
  };

  const exactMatch = calculateHomologyScore(s25Base, {
    name: 'Celular Samsung Galaxy S25 Ultra 256GB Titanium Black',
    brand: 'Samsung',
    currentPrice: 3265900
  });
  assert.strictEqual(exactMatch.isMatch, true, 'Match exacto S25 Ultra debe seguir pasando');
  assert.ok(exactMatch.score >= 85);

  const wrongStorage = calculateHomologyScore(s25Base, {
    name: 'Celular Samsung Galaxy S25 Ultra 512GB Negro',
    brand: 'Samsung',
    currentPrice: 3899900
  });
  assert.strictEqual(wrongStorage.isMatch, false, 'Storage distinto debe seguir rechazándose');

  const accessory = calculateHomologyScore(s25Base, {
    name: 'Funda protectora para Samsung Galaxy S25 Ultra 256GB Negro',
    brand: 'Genérica',
    currentPrice: 49900
  });
  assert.strictEqual(accessory.isMatch, false, 'Accesorio relacional debe seguir rechazándose');

  // Marca GA.MA legítima cuando el usuario sí busca secador/plancha
  const gamaSecador = calculateHomologyScore(
    { name: 'Secador de Cabello GA.MA 2000W' },
    { name: 'Secador de Cabello GAMA IQ Perfetto 2000W', currentPrice: 350000 },
    { threshold: 30, openSearchThreshold: 30 }
  );
  assert.strictEqual(gamaSecador.isMatch, true, 'Secador GA.MA legítimo debe seguir pasando');
}

// ============================================================================
// 4. Clustering multi-tienda con los casos reales de los screenshots
// ============================================================================
{
  const clustered = clusterHomologousOffers(
    [
      { storeKey: 'exito', marketplace: 'Éxito', name: 'Juego De Sala Cuero 3 2 1', currentPrice: 3819000 },
      { storeKey: 'alkosto', marketplace: 'Alkosto', name: 'Set de Juego MINI WORLD Cocina + 5 Cápsulas', currentPrice: 109945 }
    ],
    {
      queryBase: { name: 'juego de sala pequeño' }
    }
  );
  assert.strictEqual(clustered.groups.length, 1, 'Solo debe formar 1 grupo válido (la sala)');
  assert.strictEqual(clustered.groups[0].offers.length, 1);
  assert.strictEqual(clustered.groups[0].offers[0].storeKey, 'exito');
  assert.strictEqual(clustered.discarded.length, 1, 'Debe descartar el juguete de Alkosto');
}

console.log('✅ All HomologyMatcher & ProductClusterMatcher regression tests passed!');
