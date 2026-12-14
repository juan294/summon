# Pseudocode Notation for Plans

Use pseudocode when order changes the outcome. Name the operation, inputs and result with `@`. Number the actions under `do` in execution order. Show when state changes, what a retry repeats and what survives failure.

Add `ctx` for dependencies, `pre` for assumptions, `br` for branches, `fx` for effects, `fail` for failure and recovery, and `risk` for hazards when relevant. Resolve uncertainties before approval.

## Example

```text
@ createOrder(key, items) -> orderId
ctx: orders and stock share a database
pre: a retry uses the original key and items
do:
  1. start a transaction and claim the unique key
  2. if already claimed, verify the items match, end the transaction and return the saved orderId
  3. reserve stock and save the order with its key
  4. commit before returning orderId
fail: different items for the same key or insufficient stock -> roll back and explain why
fail: lost response -> retry with the same key
```

Check that a retry returns the original order and reserves stock only once.
