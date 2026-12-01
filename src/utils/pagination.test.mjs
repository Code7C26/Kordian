import assert from 'node:assert/strict';
import { getTotalPages, getVisiblePageNumbers, PRODUCTS_PER_PAGE } from './pagination.js';

assert.equal(getTotalPages(0, 20), 1);
assert.equal(getTotalPages(45, 20), 3);
const totalPages = getTotalPages(123, PRODUCTS_PER_PAGE);
assert.equal(PRODUCTS_PER_PAGE, 20);
assert.equal(totalPages, 7);
assert.equal(123 - ((totalPages - 1) * PRODUCTS_PER_PAGE), 3);
assert.deepEqual(getVisiblePageNumbers(2, 5), [1, 2, 3, 4, 5]);
assert.deepEqual(getVisiblePageNumbers(5, 10, 2), [3, 4, 5, 6, 7]);

console.log('pagination test passed');
