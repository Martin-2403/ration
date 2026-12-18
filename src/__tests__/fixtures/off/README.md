# Open Food Facts response fixtures

Recorded product responses that `off.spec.ts` maps, so that a change in OFF's
schema shows up as a failing test against real data (#170, #20).

Contains information from Open Food Facts, which is made available under the
[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Individual contents are under the
[Database Contents License (DbCL) 1.0](https://opendatacommons.org/licenses/dbcl/1-0/).
© Open Food Facts contributors, <https://world.openfoodfacts.org>.

Each file was retrieved on 2026-12-18 from
`https://world.openfoodfacts.org/api/v3.6/product/<barcode>?fields=code,product_name,product_name_de,product_name_en,nutrition,serving_quantity,serving_quantity_unit,serving_size`
and then trimmed to what the mapper reads: the response `status` and
`result.id`; the product's names and serving fields; and from
`nutrition.aggregated_set` its `per`, `preparation`, and for each nutrient the
mapper reads (plus a few related ids it deliberately ignores) its `source`,
`source_index`, `modifier`, `value` and `unit`. Every entry of
`nutrition.input_sets` is kept, so that `source_index` still points at the
right one, but only with its `source`, `per`, `preparation` and its
`vitamin-a` and `vitamin-e` entries (`modifier`, `value`, `unit`), which the
check for vitamins entered in IU reads. All other fields were dropped. The response and product `code` are kept, though the mapper uses the requested
barcode instead: they show OFF's normalisation (the not-found response answers
0000000000017 with `00000017`). Values are otherwise unchanged.

| File                              | Barcode       | Shows                                                                                      |
| --------------------------------- | ------------- | ------------------------------------------------------------------------------------------ |
| `nutella-3017620422003.json`      | 3017620422003 | manufacturer values; estimated micros with `~`; sodium as manufacturer with `~`            |
| `almond-drink-5411188112709.json` | 5411188112709 | packaging micros; an estimated zero (`vitamin-c`); packaging kJ with `~`; serving in grams |
| `coca-cola-5449000000996.json`    | 5449000000996 | a drink; packaging zeros; serving in millilitres                                           |
| `red-bull-90162602.json`          | 90162602      | no German name; packaging sodium                                                           |
| `not-found-0000000000017.json`    | 0000000000017 | OFF's not-found response (HTTP 404)                                                        |

None of the recorded drinks has an aggregate stated per 100 ml: OFF reported
`per: "100g"` for all of them on this date, so the per-100 ml case is tested on
an edited copy.
