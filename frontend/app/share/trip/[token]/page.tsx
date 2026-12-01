import SharedTripClient from "./SharedTripClient";

type Props = { params: Promise<{ token: string }> };

export default async function SharedTripPage({ params }: Props) {
  const { token } = await params;
  return <SharedTripClient token={token} />;
}
