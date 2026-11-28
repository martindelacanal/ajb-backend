const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

test('Maratón: guarda ganadores de su categoría, conserva tiempos y puede volver al cálculo automático', { timeout: 20000 }, async t => {
  process.env.JWT_SECRET = 'maraton-ganadores-test-only';
  const admin = { id: 1, rol: 'admin', rol_id: 1, habilitado: 'Y', modulo_olimpiadas: 1, requiere_cambio_clave: 0 };
  const disciplina = { id: 21, nombre: 'Maratón', formato: 'TIEMPO' };
  const edicion = { id: 7, habilitado: 'Y' };
  const prueba = (id, nombre, suma_medallero) => ({ id, nombre, suma_medallero, estado: 'FINALIZADA', orden: id, olimpiada_id: 7, disciplina_id: 21 });
  const categorias = [prueba(10, 'Femenino A', 'TODO'), prueba(20, 'Femenino B', 'NADA')];
  const persona = (id, prueba_id, tiempo_ms) => ({ id, prueba_id, tiempo_ms, nombre: `Corredora ${id}`, departamental_id: id,
    departamental_nombre: `Departamental ${id}`, olimpiada_id: 7, disciplina_id: 21, orden: id });
  const participantes = [persona(1, 10, 1000), persona(2, 10, null), persona(3, 10, 2000), persona(4, 20, 500)];
  let ganadores = [], medallas = [], ultimoId = 0;
  const historial = [];
  const db = { async query(sql, args = []) {
    if (sql.includes('r.nombre AS rol')) return [[admin]];
    if (sql.includes('information_schema')) {
      if (sql.includes('olimpiada_prueba_ganador')) return [[{ tablas: 1 }]];
      if (sql.includes('medallero_manual')) return [[{ columnas: 1 }]];
      if (sql.includes('AS columnas')) return [[{ columnas: 5 }]];
      return [[{ columna: 1, tablas: 2 }]];
    }
    if (sql.includes('FROM olimpiada_disciplina_config') || sql.includes('FROM olimpiada_disciplina WHERE')) return [[disciplina]];
    if (sql.includes('FROM olimpiada_puntos_puesto')) return [[{ maximo: 3 }]];
    if (sql.includes('FROM olimpiada_prueba_participante p')) {
      return [sql.includes('WHERE p.id = ?') ? participantes.filter(p => p.id === args[0]) : participantes];
    }
    if (sql.includes('FROM olimpiada_prueba_participante WHERE')) {
      assert.match(sql, /AND prueba_id = \? FOR UPDATE/);
      return [participantes.filter(p => p.prueba_id === args[2])];
    }
    if (sql.includes('FROM olimpiada_prueba WHERE')) {
      return [sql.includes('WHERE id = ?') ? categorias.filter(c => c.id === args[0]) : categorias];
    }
    if (sql.startsWith('SELECT') && sql.includes('FROM olimpiada_prueba_ganador')) {
      if (sql.includes('WHERE participante_id = ?')) return [ganadores.filter(g => g.participante_id === args[0] && g.prueba_id === args[1])];
      if (sql.includes('WHERE prueba_id = ?')) return [ganadores.filter(g => g.prueba_id === args[0])];
      return [ganadores];
    }
    if (sql.startsWith('DELETE FROM olimpiada_prueba_ganador')) {
      ganadores = ganadores.filter(g => g.prueba_id !== args[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO olimpiada_prueba_ganador')) {
      ganadores.push({ id: ++ultimoId, ...args[0] });
      return [{ insertId: ultimoId }];
    }
    if (sql.includes('FROM olimpiada_medalla m')) return [medallas];
    if (sql.startsWith('DELETE FROM olimpiada_medalla')) {
      medallas = medallas.filter(m => !args[0].includes(m.id));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO olimpiada_medalla')) {
      const [, , puesto, departamental_id, puntos_manual, prueba_id, participante_id, criterio, clave_origen] = args;
      const nombre = participantes.find(p => p.id === participante_id).departamental_nombre;
      medallas.push({ id: ++ultimoId, origen: 'AUTO', puesto, departamental_id, puntos_manual, prueba_id, participante_id, criterio, clave_origen, nombre });
      return [{ insertId: ultimoId }];
    }
    assert.fail(`Consulta no prevista: ${sql}`);
  } };
  const conexion = require.resolve('../api/connection/connection');
  require.cache[conexion] = { id: conexion, filename: conexion, loaded: true, exports: { promise: () => db } };
  const app = express();
  app.use(express.json());
  require('../api/routes/olimpiadas-pruebas')(app, {
    db, cargarOlimpiada: async () => edicion, validarDisciplinaDeOlimpiada: async () => disciplina, enTransaccion: fn => fn(db), idDeRuta: Number,
    leerTexto: (body, campo, anterior) => body[campo] ?? anterior[campo], historial: async (_db, _actor, cambio) => historial.push(cambio),
  });
  const servidor = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { servidor.closeAllConnections(); servidor.close(resolve); }));
  const token = jwt.sign({ data: JSON.stringify(admin) }, process.env.JWT_SECRET);
  const put = async (ruta, body) => {
    const res = await fetch(`http://127.0.0.1:${servidor.address().port}/olimpiadas/pruebas/${ruta}`, {
      method: 'PUT', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    return [res.status, await res.json()];
  };
  const premiar = (...ganadores) => put('10/ganadores', { ganadores });
  const posiciones = resultado => resultado.disciplina.pruebas[0].participantes.map(p => [p.id, p.puesto, p.medalla, p.tiempo_ms]);

  const plata = [null, { participante_id: 2 }, null];
  const [estado, guardado] = await premiar(...plata);
  assert.equal(estado, 200, JSON.stringify(guardado));
  assert.equal(guardado.disciplina.permite_elegir_medallas, true);
  assert.deepEqual(guardado.disciplina.pruebas[0].ganadores.map(g => [g.puesto, g.participante_id]), [[2, 2]]);
  assert.deepEqual(posiciones(guardado), [[2, 2, 'PLATA', null], [1, 4, null, 1000], [3, 5, null, 2000]]);
  assert.deepEqual(medallas.map(m => [m.puesto, m.participante_id, m.departamental_id]), [[2, 2, 2]]);
  const adjudicacionId = ganadores[0].id;
  const cambios = historial.length;

  assert.equal((await premiar({ participante_id: 4 }))[0], 409);
  assert.equal((await premiar({ participante_id: 2 }, { participante_id: 2 }))[0], 400);
  const [estadoMover, mover] = await put('participantes/2', { prueba_id: 20 });
  assert.equal(estadoMover, 409);
  assert.match(mover, /medalla antes de mover/);
  assert.equal((await premiar(...plata))[0], 200);
  assert.equal(ganadores[0].id, adjudicacionId);
  assert.equal(historial.length, cambios);

  const [estadoLimpiar, limpio] = await premiar();
  assert.equal(estadoLimpiar, 200, JSON.stringify(limpio));
  assert.deepEqual(limpio.disciplina.pruebas[0].ganadores, []);
  assert.deepEqual(posiciones(limpio), [[1, 1, 'ORO', 1000], [3, 2, 'PLATA', 2000], [2, null, null, null]]);
  assert.deepEqual(medallas.map(m => [m.puesto, m.participante_id]), [[1, 1], [2, 3]]);
});
