interface OrderLine { line_no: number; sku: string; quantity: number }
export interface Order {
  id: string;
  request_code: string;
  priority: string;
  needed_on: string;
  instructions: string;
  correlation_ref: string;
  items: OrderLine[];
  status: 'REQUESTED';
}

export const orderForm = `<form action="/order" method="post" aria-label="New order" data-order novalidate>
  <div class="form-grid">
    <label>Request code<input name="request_code" data-testid="request_code"></label>
    <label>Priority<select name="priority" data-testid="priority">
      <option value="NORMAL">Normal</option><option value="URGENT">Urgent</option>
    </select></label>
    <label>Needed on<input name="needed_on" type="date" data-testid="needed_on"></label>
    <label>Instructions<input name="instructions" data-testid="instructions"></label>
    <label>Correlation reference<input name="correlation_ref" data-testid="correlation_ref"></label>
  </div>
  <section aria-label="Items" data-testid="order-items">
    <div data-order-lines></div>
    <button type="button" data-add-line>Add item</button>
  </section>
  <dialog aria-label="Add item">
    <label>Line number<input data-new-line type="number" min="1"></label>
    <p data-line-error hidden></p>
    <button type="button" data-confirm-line>Insert line</button>
    <button type="button" data-cancel-line>Cancel</button>
  </dialog>
  <p class="form-error" role="alert" hidden></p>
  <button type="submit" class="primary">Save order</button>
</form>`;

const orders = new Map<string, Order>();
let nextId = 1001;

export function searchOrders(ref: string) {
  return [...orders.values()].filter(order => order.correlation_ref === ref);
}

export function getOrder(id: string) {
  return orders.get(id);
}

export function storeOrder(data: Record<string, unknown>, isDate: (value: string) => boolean) {
  const { request_code, priority, needed_on, instructions, correlation_ref, items } = data;
  if (typeof request_code !== 'string' || !request_code.trim() ||
      typeof priority !== 'string' || !['NORMAL', 'URGENT'].includes(priority) ||
      typeof needed_on !== 'string' || !isDate(needed_on) ||
      typeof instructions !== 'string' || typeof correlation_ref !== 'string' || !Array.isArray(items) || !items.length) {
    return { status: 422, error: 'Enter request code, priority, date, and at least one item.' } as const;
  }
  if (correlation_ref && searchOrders(correlation_ref).length) {
    return { status: 409, error: 'An order already exists for this correlation reference.' } as const;
  }
  const seen = new Set<number>();
  const lines: OrderLine[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') return { status: 422, error: 'Invalid order line.' } as const;
    const { line_no, sku, quantity } = item;
    if (!Number.isSafeInteger(line_no) || line_no <= 0 || seen.has(line_no) ||
        typeof sku !== 'string' || !sku.trim() || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 999) {
      return { status: 422, error: 'Each order line needs a unique line number, SKU and quantity between 1 and 999.' } as const;
    }
    seen.add(line_no);
    lines.push({ line_no, sku, quantity });
  }
  const order: Order = {
    id: `O-${nextId++}`, status: 'REQUESTED', request_code, priority, needed_on, instructions, correlation_ref,
    items: lines.sort((a, b) => a.line_no - b.line_no),
  };
  orders.set(order.id, order);
  return { status: 201, order } as const;
}
