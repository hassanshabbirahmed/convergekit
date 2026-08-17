import { AdminGuard } from '@/components/admin-guard'
import { AgentOpsDashboard } from '@/components/admin/agent-ops-dashboard'

export default function AdminAgentOpsPage() {
  return (
    <AdminGuard>
      <AgentOpsDashboard />
    </AdminGuard>
  )
}
