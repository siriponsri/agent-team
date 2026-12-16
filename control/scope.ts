// Release scope is process policy. The API cannot change it.
export function selectScope(mode:string, choice?:string) {
  const s=choice ?? (mode==="qml" ? "coding" : "full")
  if (s!=="coding" && s!=="full") throw Error("INVALID_RELEASE_SCOPE")
  return s
}
export const releaseScope=selectScope(process.env.TEAM_MODE ?? "qml",process.env.TEAM_RELEASE_SCOPE)
export const coding=releaseScope==="coding"
export function codingMutation(b:any){
  return b?.kind==="memory" || b?.kind==="skill" || (b?.kind==="job" && b.action==="attest")
}
export function codingJob(j:any){
  return !j.campaign && !j.canary_id && !j.snapshot?.release && !j.snapshot?.patch &&
    j.model_policy_id==="local-only"
}
