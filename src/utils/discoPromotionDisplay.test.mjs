import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyDiscoPromotionToOffers,
  applyDiscoPromotionToProduct,
} from './discoPromotionDisplay.js'
import { isDiscountedOffer, isProductOnOffer } from './productOffers.js'

test('recognizes a supermarket offer from its current and reference prices', () => {
  assert.equal(isDiscountedOffer({ cash_price: 90, list_price: 120 }), true)
  assert.equal(isDiscountedOffer({ price: 120, listPrice: 120 }), false)
  assert.equal(isDiscountedOffer({ price: 130, listPrice: 120 }), false)
})

test('preserves offer labels while analysis is pending and recognizes discounted stores', () => {
  assert.equal(isProductOnOffer({ status: 'OFERTA', priceStatusPending: true }, []), true)
  assert.equal(isProductOnOffer({ status: 'EN_PRECIO' }, [{ price: 90, listPrice: 120 }]), true)
  assert.equal(isProductOnOffer({ status: 'EN_PRECIO' }, [{ price: 90, listPrice: 90 }]), false)
})

test('uses the verified Disco promotion and reference price for displayed offers', () => {
  const offers = [
    { id: 'disco', supermarket: 'Disco', price: 2300, listPrice: null },
    { id: 'mami', supermarket: 'Mami', price: 2100, listPrice: null },
  ]

  const displayedOffers = applyDiscoPromotionToOffers(offers, {
    promotionPrice: 1837.5,
    referencePrice: 2450,
  })

  assert.deepEqual(displayedOffers.map(({ id, price, listPrice }) => ({ id, price, listPrice })), [
    { id: 'disco', price: 1837.5, listPrice: 2450 },
    { id: 'mami', price: 2100, listPrice: null },
  ])
  assert.equal(offers[0].price, 2300)
})

test('does not replace prices when the promotion values are invalid', () => {
  const offers = [{ supermarket: 'Disco', price: 2300, listPrice: null }]

  assert.equal(applyDiscoPromotionToOffers(offers, {
    promotionPrice: 2450,
    referencePrice: 2300,
  }), offers)
})

test('updates the catalog primary offer when a Disco promotion becomes available', () => {
  const product = {
    currentPrice: 2300,
    primaryStore: { id: 'disco', name: 'Disco', listPrice: null },
    primaryOffer: { id: 'disco', supermarket: 'Disco', price: 2300, listPrice: null },
    otherStores: [{ id: 'mami', supermarket: 'Mami', price: 2100, listPrice: null }],
  }

  const promotedProduct = applyDiscoPromotionToProduct(product, {
    promotionPrice: 1837.5,
    referencePrice: 2450,
  })

  assert.equal(promotedProduct.currentPrice, 1837.5)
  assert.equal(promotedProduct.primaryOffer.id, 'disco')
  assert.equal(promotedProduct.primaryOffer.listPrice, 2450)
  assert.equal(promotedProduct.otherStores[0].id, 'mami')
  assert.equal(product.currentPrice, 2300)
})
