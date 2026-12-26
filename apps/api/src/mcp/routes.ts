import { RequestMethod, type Type } from '@nestjs/common';
import {
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import type { ModulesContainer } from '@nestjs/core';

type Class = new (...args: never[]) => unknown;

/** What the controllers say about one HTTP route. */
export interface Route {
  /** `GET /v1/bookings/:id` */
  id: string;
  method: string;
  path: string;
  pathParams: string[];
  /** Single `@Query('name')` parameters. */
  queryParams: string[];
  queryClass?: Class;
  bodyClass?: Class;
  /** A query or body without a class; its fields are not known here. */
  openQuery: boolean;
  openBody: boolean;
}

const PRIMITIVES: unknown[] = [Object, String, Number, Boolean, Array];

function classOf(type: unknown): Class | undefined {
  return typeof type === 'function' && !PRIMITIVES.includes(type)
    ? (type as Class)
    : undefined;
}

function controllerRoutes(controller: Type): Route[] {
  const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
  const prototype = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype).flatMap((name) => {
    const handler = Object.getOwnPropertyDescriptor(prototype, name)
      ?.value as unknown;
    if (typeof handler !== 'function') return [];
    const verb = Reflect.getMetadata(METHOD_METADATA, handler) as
      RequestMethod | undefined;
    if (verb === undefined) return [];
    const own = Reflect.getMetadata(PATH_METADATA, handler) as string;
    const path = `/${[base, own]
      .map((part) => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/')}`;
    const method = RequestMethod[verb];
    const route: Route = {
      id: `${method} ${path}`,
      method,
      path,
      pathParams: [...path.matchAll(/:(\w+)/g)].map((match) => match[1]),
      queryParams: [],
      openQuery: false,
      openBody: false,
    };
    const types = (Reflect.getMetadata('design:paramtypes', prototype, name) ??
      []) as unknown[];
    const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ??
      {}) as Record<string, { index: number; data?: unknown }>;
    for (const [key, { index, data }] of Object.entries(args)) {
      const kind = Number(key.split(':')[0]);
      if (kind === Number(RouteParamtypes.QUERY)) {
        if (typeof data === 'string') route.queryParams.push(data);
        else if (classOf(types[index]))
          route.queryClass = classOf(types[index]);
        else route.openQuery = true;
      }
      if (kind === Number(RouteParamtypes.BODY)) {
        if (typeof data !== 'string' && classOf(types[index]))
          route.bodyClass = classOf(types[index]);
        else route.openBody = true;
      }
    }
    return [route];
  });
}

/** Every route of the running application except /mcp itself. */
export function applicationRoutes(
  modules: ModulesContainer,
): Map<string, Route> {
  const routes = new Map<string, Route>();
  for (const module of modules.values())
    for (const { metatype } of module.controllers.values())
      for (const route of controllerRoutes(metatype as Type))
        if (!/^\/mcp(?:\/|$)/.test(route.path)) routes.set(route.id, route);
  return routes;
}
