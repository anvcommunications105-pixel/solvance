import { PageHeader } from '@/components/layout/PageHeader';
import { AiAgentsPanel } from './AiAgentsPanel';

export function AiVoiceAgentPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="AI Voice Agent" breadcrumbs={['Smart Suite', 'AI Voice Agent']} />
      <AiAgentsPanel />
    </div>
  );
}
