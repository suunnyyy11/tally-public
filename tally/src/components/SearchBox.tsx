import { SEARCH_MAX_LEN } from "@/lib/data/search";
import type { Category } from "@/lib/money/types";

export function SearchBox({
  categories,
  values,
}: {
  categories: Category[];
  values: { q: string; category: string; from: string; to: string };
}) {
  return (
    <form className="sbox" action="/history" method="get" role="search">
      <label className="sfield sq">
        <span className="lab">Search</span>
        <input
          type="search"
          name="q"
          defaultValue={values.q}
          maxLength={SEARCH_MAX_LEN}
          placeholder="Merchant or amount, like swiggy or ₹649"
          autoComplete="off"
        />
      </label>
      <label className="sfield">
        <span className="lab">Category</span>
        <select name="category" defaultValue={values.category}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="sfield">
        <span className="lab">From</span>
        <input type="date" name="from" defaultValue={values.from} />
      </label>
      <label className="sfield">
        <span className="lab">To</span>
        <input type="date" name="to" defaultValue={values.to} />
      </label>
      <button type="submit" className="sgo">
        Search
      </button>
    </form>
  );
}
