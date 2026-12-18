import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyBasket, setPackets, summarise } from './basket.ts'

test('totals the basket and lists the whole catalogue', () => {
  const summary = summarise(setPackets(setPackets(emptyBasket, 'peas', 2), 'marigold', 1))
  assert.equal(summary.total, '£9.00')
  assert.deepEqual(summary.items.map(({ id, quantity }) => [id, quantity]), [['peas', 2], ['marigold', 1]])
  assert.equal(summary.catalogue.length, 3)
})

test('refuses a quantity outside the limit and leaves the basket alone', () => {
  for (const quantity of [-1, 21, 1.5, Number.NaN]) {
    assert.throws(() => setPackets(emptyBasket, 'peas', quantity), /0 to 20 packets/)
  }

  assert.equal(emptyBasket.peas, 0)
})
