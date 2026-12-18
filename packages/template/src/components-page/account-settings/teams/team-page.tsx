import { Team } from "../../..";
import { useUser } from "../../../lib/hooks";
import { PageLayout } from "../page-layout";
import { LeaveTeamSection } from "./leave-team-section";
import { MemberApiKeysSection } from "./member-api-keys-section";
import { TeamApiKeysSection } from "./team-api-keys-section";
import { TeamDisplayNameSection } from "./team-display-name-section";
import { TeamAccessGate } from "./team-identity-section";
import { TeamMemberInvitationSection } from "./team-member-invitation-section";
import { TeamMemberListSection } from "./team-member-list-section";
import { TeamProfileImageSection } from "./team-profile-image-section";
import { TeamUserProfileSection } from "./team-profile-user-section";


export function TeamPage(props: { team: Team }) {
  const user = useUser({ or: "redirect" });
  return (
    <PageLayout>
      <TeamAccessGate key={`${user.id}-${props.team.id}`} team={props.team}>
        <TeamUserProfileSection key={`user-profile-${props.team.id}`} team={props.team} />
        <TeamProfileImageSection key={`profile-image-${props.team.id}`} team={props.team} />
        <TeamDisplayNameSection key={`display-name-${props.team.id}`} team={props.team} />
        <TeamMemberListSection key={`member-list-${props.team.id}`} team={props.team} />
        <TeamMemberInvitationSection key={`member-invitation-${props.team.id}`} team={props.team} />
        <MemberApiKeysSection key={`member-api-keys-${props.team.id}`} team={props.team} />
        <TeamApiKeysSection key={`api-keys-${props.team.id}`} team={props.team} />
        <LeaveTeamSection key={`leave-team-${props.team.id}`} team={props.team} />
      </TeamAccessGate>
    </PageLayout>
  );
}
