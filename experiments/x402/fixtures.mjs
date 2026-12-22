// All identifiers, times, quantities and observations are invented.
export function sample() {
  return {
    now: 110,
    quote: {
      genesis: 'fixture:lean', asset: 'native:SOLLC', amount: '250000',
      payer: 'fixture:reader', payTo: 'fixture:publisher',
      invoice: 'fixture:invoice-a', operation: 'fixture:article-a',
      issuedAt: 100, expiresAt: 120
    },
    binding: { invoice: 'fixture:invoice-a', operation: 'fixture:article-a', tx: 'fixture:tx-a' },
    evidence: {
      genesis: 'fixture:lean', tx: 'fixture:tx-a', slot: 90, commitment: 'finalized',
      result: 'success', complete: true,
      transfers: [{
        payer: 'fixture:reader', payTo: 'fixture:publisher', asset: 'native:SOLLC', amount: '250000'
      }]
    }
  }
}

export const cases = [
  ['matching transfer', 'settled', 'matches-fixture', () => {}],
  ['another genesis', 'mismatched', 'network', x => { x.evidence.genesis = 'fixture:other' }],
  ['one unit short', 'mismatched', 'amount', x => { x.evidence.transfers[0].amount = '249999' }],
  ['one unit extra', 'mismatched', 'amount', x => { x.evidence.transfers[0].amount = '250001' }],
  ['wrong recipient', 'mismatched', 'payTo', x => { x.evidence.transfers[0].payTo = 'fixture:other' }],
  ['wrong payer', 'mismatched', 'payer', x => { x.evidence.transfers[0].payer = 'fixture:other' }],
  ['other asset', 'mismatched', 'asset', x => { x.evidence.transfers[0].asset = 'token:SOLLC' }],
  ['wrong invoice', 'mismatched', 'binding', x => { x.binding.invoice = 'fixture:invoice-b' }],
  ['wrong resource', 'mismatched', 'binding', x => { x.binding.operation = 'fixture:article-b' }],
  ['other transaction', 'mismatched', 'binding', x => { x.evidence.tx = 'fixture:tx-b' }],
  ['no transfer', 'mismatched', 'transfer-count', x => { x.evidence.transfers = [] }],
  ['two transfers', 'mismatched', 'transfer-count', x => { x.evidence.transfers.push(x.evidence.transfers[0]) }],
  ['first seen at deadline', 'expired', 'first-observation-deadline', x => { x.now = 120 }],
  ['processed', 'pending', 'await-finality', x => { x.evidence.commitment = 'processed' }],
  ['confirmed', 'pending', 'await-finality', x => { x.evidence.commitment = 'confirmed' }],
  ['execution error', 'failed', 'execution', x => { x.evidence.result = 'error' }],
  ['missing transaction', 'unavailable', 'missing-reference', x => { x.evidence = null }],
  ['no trusted link', 'unavailable', 'missing-reference', x => { x.binding = null }],
  ['missing outcome', 'unavailable', 'missing-final-outcome', x => { x.evidence.result = null }],
  ['unknown finality', 'unavailable', 'missing-final-outcome', x => { x.evidence.commitment = null }],
  ['incomplete trace', 'unavailable', 'trace', x => { x.evidence.complete = false }],
  ['bad clock', 'unavailable', 'quote-or-clock', x => { x.now = 99 }],
  ['rounded quantity', 'unavailable', 'malformed-transfer', x => { x.evidence.transfers[0].amount = 250000 }]
]
