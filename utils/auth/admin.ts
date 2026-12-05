import { cache } from "react";
import { createClient } from "@/utils/supabase/server";

// One auth check per request: the admin layout, the page and every server
// action it calls used to ask Supabase Auth and read `profiles` again, each a
// round trip to the database's region.
export const getAdminSession = cache(async () => {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { user: null, isAdmin: false };
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  return { user, isAdmin: profile?.role === "admin" };
});
