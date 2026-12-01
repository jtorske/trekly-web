import PlanPageClient from "./PlanPageClient";

type Props = { params: Promise<{ id: string }> };

export default async function GuidePlanPage({ params }: Props) {
  const { id } = await params;
  return <PlanPageClient id={id} />;
}
