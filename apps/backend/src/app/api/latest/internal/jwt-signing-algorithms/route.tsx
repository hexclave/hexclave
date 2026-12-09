import { getProjectJwtSigningStatus } from "@/lib/tokens";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { adaptSchema, adminAuthTypeSchema, yupArray, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { jwtSigningAlgorithms } from "@hexclave/shared/dist/utils/jwt-algorithms";

export const GET = createSmartRouteHandler({
  metadata: {
    hidden: true,
  },
  request: yupObject({
    auth: yupObject({
      type: adminAuthTypeSchema.defined(),
      tenancy: adaptSchema.defined(),
    }),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      signing_algorithm: yupString().oneOf(jwtSigningAlgorithms).defined(),
      accepted_algorithms: yupArray(yupObject({
        algorithm: yupString().oneOf(jwtSigningAlgorithms).defined(),
        accepted_until_millis: yupNumber().nullable().defined(),
      }).defined()).defined(),
    }).defined(),
  }),
  handler: async (req) => {
    const status = await getProjectJwtSigningStatus(req.auth.tenancy.project.id);
    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        signing_algorithm: status.signingAlgorithm,
        accepted_algorithms: status.acceptedAlgorithms.map((accepted) => ({
          algorithm: accepted.algorithm,
          accepted_until_millis: accepted.acceptedUntil?.getTime() ?? null,
        })),
      },
    };
  },
});
