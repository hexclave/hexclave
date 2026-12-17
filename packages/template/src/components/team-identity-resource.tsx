import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import { Button, Typography } from "@hexclave/ui";
import { ReactNode, useEffect, useState } from "react";
import { useTranslation } from "../lib/translations";

export function IdentityResource<Value>(props: {
  load: () => Promise<Value>,
  keepPreviousWhileRefreshing?: boolean,
  loading: string,
  error: string,
  children: (value: Value, refreshing: boolean, setValue: (value: Value) => void) => ReactNode,
}) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ load: () => Promise<Value>, result: Result<Value> }>();
  const { load } = props;
  useEffect(() => {
    let active = true;
    runAsynchronously(async () => {
      const result = await Result.fromPromise(load());
      if (active) setResponse({ load, result });
    });
    return () => {
      active = false;
    };
  }, [load, attempt]);

  if (!response || (response.load !== load && !props.keepPreviousWhileRefreshing)) {
    return <Typography role="status" variant="secondary">{props.loading}</Typography>;
  }
  if (response.result.status === "error") {
    return <div className="flex items-center justify-between gap-2">
      <Typography role="alert" variant="destructive">{props.error}</Typography>
      <Button variant="secondary" onClick={() => {
        setResponse(undefined);
        setAttempt(attempt + 1);
      }}>{t("Retry")}</Button>
    </div>;
  }
  return <>{props.children(response.result.data, response.load !== load, value => {
    setResponse(current => current === response ? { load: response.load, result: Result.ok(value) } : current);
  })}</>;
}
