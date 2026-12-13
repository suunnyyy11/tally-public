import { CategoryManager } from "@/components/CategoryManager";
import { Block } from "@/components/Block";
import { createServerSupabase } from "@/lib/supabase/server";
import { listCategories } from "@/lib/data/categories";

export default async function CategoriesPage() {
  const sb = await createServerSupabase();
  const categories = await listCategories(sb);
  return (
    <div className="band bento">
      <Block span={7}>
        <h1>Categories</h1>
        <p className="status">
          Deleting a category moves its spends, merchant rules and budget to Other. Other and Income stay.
        </p>
        <CategoryManager categories={categories} />
      </Block>
    </div>
  );
}
