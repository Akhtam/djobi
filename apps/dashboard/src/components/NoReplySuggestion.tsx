/** Offers to close an application nobody has answered for a month. Renders nothing before that. */
import type { ApplicationListItem, ApplicationStage } from '@djobi/shared';
import { daysWithoutReply } from '../lib/stages';

export function NoReplySuggestion({
  application,
  onStageChange,
}: {
  application: ApplicationListItem;
  onStageChange: (id: string, stage: ApplicationStage) => void;
}) {
  const days = daysWithoutReply(application, new Date());
  if (days === null) return null;
  return (
    <p className="no-reply">
      <span>{days} days without a reply</span>
      <button
        type="button"
        className="no-reply__mark"
        onClick={() => onStageChange(application.id, 'no_reply')}
      >
        Mark as no reply
      </button>
    </p>
  );
}
