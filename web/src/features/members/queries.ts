import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../lib/app-context";
import type { MemberFilters, MemberInput, MemberStatus, SellMembershipInput } from "../../lib/gateway/types";

export const keys = {
  members: (gym: string) => ["members", gym] as const,
  list: (gym: string, f: MemberFilters) => ["members", gym, "list", f] as const,
  detail: (gym: string, id: string) => ["members", gym, "detail", id] as const,
  products: (gym: string) => ["products", gym] as const
};

export function useMembers(filters: MemberFilters) {
  const { gateway, gym } = useApp();
  return useQuery({
    queryKey: keys.list(gym.id, filters),
    queryFn: () => gateway.listMembers(gym.id, filters),
    placeholderData: (prev) => prev
  });
}

export function useMember(id: string) {
  const { gateway, gym } = useApp();
  return useQuery({ queryKey: keys.detail(gym.id, id), queryFn: () => gateway.getMember(gym.id, id) });
}

export function useMemberHistory(id: string) {
  const { gateway, gym } = useApp();
  const base = keys.detail(gym.id, id);
  return {
    memberships: useQuery({ queryKey: [...base, "memberships"], queryFn: () => gateway.listMemberships(gym.id, id) }),
    charges: useQuery({ queryKey: [...base, "charges"], queryFn: () => gateway.listCharges(gym.id, id) }),
    payments: useQuery({ queryKey: [...base, "payments"], queryFn: () => gateway.listPayments(gym.id, id) }),
    access: useQuery({ queryKey: [...base, "access"], queryFn: () => gateway.listAccess(gym.id, id, 100) })
  };
}

export function useProducts() {
  const { gateway, gym } = useApp();
  return useQuery({ queryKey: keys.products(gym.id), queryFn: () => gateway.listProducts(gym.id), staleTime: 60_000 });
}

/** Tras cualquier cambio se invalida todo lo del socio y el listado (saldos y estado dependen de varias tablas). */
function useInvalidateMembers() {
  const qc = useQueryClient();
  const { gym } = useApp();
  return () => qc.invalidateQueries({ queryKey: keys.members(gym.id) });
}

export function useSaveMember() {
  const { gateway, gym } = useApp();
  const invalidate = useInvalidateMembers();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: MemberInput }) =>
      id ? gateway.updateMember(gym.id, id, input).then(() => id) : gateway.createMember(gym.id, input),
    onSuccess: invalidate
  });
}

export function useSetMemberStatus() {
  const { gateway, gym } = useApp();
  const invalidate = useInvalidateMembers();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: MemberStatus }) => gateway.setMemberStatus(gym.id, id, status),
    onSuccess: invalidate
  });
}

export function useSellMembership(memberId: string) {
  const { gateway, gym } = useApp();
  const invalidate = useInvalidateMembers();
  return useMutation({
    mutationFn: (input: SellMembershipInput) => gateway.sellMembership(gym.id, memberId, input),
    onSuccess: invalidate
  });
}

export function useCancelMembership() {
  const { gateway, gym } = useApp();
  const invalidate = useInvalidateMembers();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => gateway.cancelMembership(gym.id, id, reason),
    onSuccess: invalidate
  });
}
