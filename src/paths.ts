/** Meshery Server API paths used by mesheryctl list commands (see mesheryctl list.go). */
export const API = {
  connections: 'api/integrations/connections',
  designs: 'api/pattern',
  models: 'api/registry/models',
  components: 'api/registry/components',
  relationships: 'api/registry/relationships',
  workspaces: 'api/workspaces',
  organizations: 'api/identity/orgs',
  /** Unauthenticated version probe used for structured system status. */
  version: 'api/system/version',
  /** Active provider selection probe. */
  provider: 'api/provider',
  designDeploy: 'api/pattern/deploy',
  designEvaluate: 'api/registry/relationships/evaluate',
  k8sContexts: 'api/system/kubernetes/contexts',
} as const;
