import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";

export function useDesktopModels(enabled: boolean) {
  const query = useQuery({
    queryKey: ["system", "models"],
    queryFn: api.getModelsStatus,
    enabled,
    refetchInterval: (query) => query.state.data?.downloading ? 800 : false,
  });
  const models = query.data?.models ?? [];
  const ready = ["smad", "ast"].every((key) =>
    models.some((model) => model.key === key && (model.status === "bundled" || model.status === "cached"))
  );
  return { query, ready };
}
