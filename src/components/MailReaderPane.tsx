import { useEmailDetail } from "../hooks/useEmails.ts";
import { useSentDetail } from "../hooks/useSent.ts";
import EmailReader, { ReaderEmpty, ReaderError, ReaderLoading } from "./EmailReader.tsx";

interface Props {
  folder: "inbox" | "sent";
  emailId: number | null;
  onBack: () => void;
  onDelete: () => void;
  onDownload: (id: number) => void;
}

export default function MailReaderPane({ folder, emailId, onBack, onDelete, onDownload }: Props) {
  const emailQuery = useEmailDetail(folder === "inbox" ? emailId : null);
  const sentQuery = useSentDetail(folder === "sent" ? emailId : null);

  if (emailId === null) return <ReaderEmpty />;

  const activeQuery = folder === "inbox" ? emailQuery : sentQuery;
  if (activeQuery.isPending) return <ReaderLoading />;
  if (activeQuery.isError) {
    return (
      <ReaderError
        message={activeQuery.error.message}
        onRetry={() => {
          void activeQuery.refetch();
        }}
      />
    );
  }

  if (folder === "inbox") {
    const detail = emailQuery.data;
    if (detail === undefined) return <ReaderEmpty />;
    return (
      <EmailReader
        key={`in-${detail.id}`}
        kind="inbox"
        email={detail}
        onDelete={onDelete}
        onDownload={detail.hasRaw ? () => onDownload(detail.id) : undefined}
        onBack={onBack}
      />
    );
  }

  const detail = sentQuery.data;
  if (detail === undefined) return <ReaderEmpty />;
  return (
    <EmailReader
      key={`sent-${detail.id}`}
      kind="sent"
      email={detail}
      onDelete={onDelete}
      onBack={onBack}
    />
  );
}
