import { defineResource, type Resource, type ResourceContext } from "../index.ts";
import { LISTENER_VARIABLE, LOOPBACK_HOST, type LoopbackHost } from "../internal/loopback-host.ts";
import { SURROUNDINGS } from "../internal/surroundings.ts";

export type { LoopbackHost } from "../internal/loopback-host.ts";

export interface LoopbackCall {
  readonly listeningFor: string | undefined;
  readonly interactive: boolean;
}

type Nothing = Readonly<Record<never, never>>;

const typedResource = <T>(shape: {
  readonly kind: "resource";
  create(ctx: ResourceContext): T;
}): Resource<T, Nothing, Nothing> => shape;

/** The processes of the machine the call runs on. Replace it in a test with `replace(loopbackHost, fake)`. */
export const loopbackHost: Resource<LoopbackHost, Nothing, Nothing> = typedResource(LOOPBACK_HOST);

/** Whether the call is the listener `launch` started, for which flow, and whether a person reads its output, so `login` opens the browser for them. */
export const loopbackCall: Resource<LoopbackCall, Nothing, Nothing> = defineResource({
  create: (ctx): LoopbackCall => ({
    listeningFor: ctx[SURROUNDINGS].env[LISTENER_VARIABLE],
    interactive: ctx[SURROUNDINGS].isTTY,
  }),
});
