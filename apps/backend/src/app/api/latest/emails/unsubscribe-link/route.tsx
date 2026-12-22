import { withExternalDbSyncUpdate } from "@/lib/external-db-sync";
import { getSoleTenancyFromProjectBranch } from "@/lib/tenancies";
import { getPrismaClientForTenancy, globalPrismaClient } from "@/prisma-client";
import { VerificationCodeType } from "@/generated/prisma/client";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  if (!code || code.length !== 45)
    return new Response('Invalid code', { status: 400 });

  const codeLower = code.toLowerCase();
  const verificationCode = await globalPrismaClient.verificationCode.findFirst({
    where: {
      code: codeLower,
      method: { equals: {} },
      type: VerificationCodeType.ONE_TIME_PASSWORD,
    },
  });

  const data = verificationCode?.data;
  if (!verificationCode || !data || typeof data !== "object" || Array.isArray(data)
    || typeof data.user_id !== "string" || typeof data.notification_category_id !== "string") {
    return new Response('Invalid code', { status: 404 });
  }
  if (verificationCode.expiresAt < new Date()) return new Response('Expired code', { status: 410 });
  if (verificationCode.usedAt) {
    return new Response('<p>You have already unsubscribed from this notification group</p>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  }
  const { user_id, notification_category_id } = data;

  await globalPrismaClient.verificationCode.update({
    where: {
      projectId_branchId_code: {
        projectId: verificationCode.projectId,
        branchId: verificationCode.branchId,
        code: codeLower,
      },
    },
    data: { usedAt: new Date() },
  });

  const tenancy = await getSoleTenancyFromProjectBranch(verificationCode.projectId, verificationCode.branchId);

  const prisma = await getPrismaClientForTenancy(tenancy);

  await prisma.userNotificationPreference.upsert({
    where: {
      tenancyId_projectUserId_notificationCategoryId: {
        tenancyId: tenancy.id,
        projectUserId: user_id,
        notificationCategoryId: notification_category_id,
      },
    },
    update: withExternalDbSyncUpdate({
      enabled: false,
    }),
    create: withExternalDbSyncUpdate({
      tenancyId: tenancy.id,
      projectUserId: user_id,
      notificationCategoryId: notification_category_id,
      enabled: false,
    }),
  });

  return new Response('<p>Successfully unsubscribed from notification group</p>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  });
}
