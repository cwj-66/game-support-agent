import teams from '../../app/services/support_teams.json'

export const SUPPORT_TEAMS = teams
export const TEAM_BY_ID = Object.fromEntries(teams.map((team) => [team.id, team]))
export const TEAM_OPTIONS = teams.map((team) => ({ value: team.id, label: team.name }))
export const routingLabel = (routing) => routing?.status === 'assigned'
  ? TEAM_BY_ID[routing.category]?.name || '待分派'
  : '待分派'
