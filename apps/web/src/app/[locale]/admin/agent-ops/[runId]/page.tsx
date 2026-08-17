import { AdminGuard } from '@/components/admin-guard'
import { AgentRunDetail } from '@/components/admin/agent-run-detail'

export default function AdminAgentRunPage() {
  return (
    <AdminGuard>
      <AgentRunDetail />
    </AdminGuard>
  )
}
