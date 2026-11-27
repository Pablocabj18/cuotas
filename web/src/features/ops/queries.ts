import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../lib/app-context";
import type { PaymentInput } from "../../lib/gateway/types";

export function useRegisterPayment(memberId: string) {
  const { gateway, gym } = useApp();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PaymentInput) => gateway.registerPayment(gym.id, memberId, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["members", gym.id] });
      qc.invalidateQueries({ queryKey: ["dashboard", gym.id] });
    }
  });
}

export function useBranches() {
  const { gateway, gym } = useApp();
  return useQuery({ queryKey: ["branches", gym.id], queryFn: () => gateway.listBranches(gym.id), staleTime: 300_000 });
}

export function useCheckIn() {
  const { gateway, gym } = useApp();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ branchId, memberId, key }: { branchId: string; memberId: string; key: string }) =>
      gateway.checkIn(gym.id, branchId, memberId, key),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["gym-access", gym.id] });
      qc.invalidateQueries({ queryKey: ["dashboard", gym.id] });
      qc.invalidateQueries({ queryKey: ["members", gym.id] });
    }
  });
}

export function useGymAccess(limit = 30) {
  const { gateway, gym } = useApp();
  return useQuery({ queryKey: ["gym-access", gym.id, limit], queryFn: () => gateway.listGymAccess(gym.id, limit) });
}

export function useDashboard() {
  const { gateway, gym } = useApp();
  return useQuery({ queryKey: ["dashboard", gym.id], queryFn: () => gateway.getDashboard(gym.id) });
}
