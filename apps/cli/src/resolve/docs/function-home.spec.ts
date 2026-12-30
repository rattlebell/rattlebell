import type { SpecFunctionFields } from '@rattlebell/contracts-comparison/contracts.fixtures';

import type { FunctionHome } from './function-home.ts';

import { buildSpecFunction } from '@rattlebell/contracts-comparison/contracts.fixtures';
import { expect, it } from 'vitest';

import { recordedDocuments } from '../../testing/recorded-documents.ts';
import { findFunctionHome } from './function-home.ts';

const { shapes } = recordedDocuments;

it.each<{ path: string; owner: Required<SpecFunctionFields>['owner']; home: FunctionHome; }>([
  { path: 'acme__shapes::codec::f', owner: null, home: { kind: 'module', modulePath: 'acme__shapes::codec' } },
  { path: 'f', owner: null, home: { kind: 'module', modulePath: 'acme__shapes' } },
  {
    path: '<&acme__shapes::codec::Set<T> as core::fmt::Debug>::f',
    owner: { kind: 'impl', type: '&acme__shapes::codec::Set<T>', trait: 'core::fmt::Debug' },
    home: { kind: 'type', modulePath: 'acme__shapes::codec', path: 'acme__shapes::codec::Set', isOfPackage: true },
  },
  {
    path: '<[u8] as acme__shapes::codec::Encode<T>>::f',
    owner: { kind: 'impl', type: '[u8]', trait: 'acme__shapes::codec::Encode<T>' },
    home: { kind: 'type', modulePath: 'acme__shapes::codec', path: '[u8]', isOfPackage: false },
  },
  {
    path: '<acme__shapes_more::Set as core::fmt::Debug>::f',
    owner: { kind: 'impl', type: 'acme__shapes_more::Set', trait: 'core::fmt::Debug' },
    home: { kind: 'type', modulePath: 'acme__shapes', path: 'acme__shapes_more::Set', isOfPackage: false },
  },
  {
    path: 'acme__shapes::codec::Encode<T>::f',
    owner: { kind: 'trait', trait: 'acme__shapes::codec::Encode<T>' },
    home: { kind: 'trait', modulePath: 'acme__shapes::codec', path: 'acme__shapes::codec::Encode' },
  },
])('finds the home of $path', (testCase) =>
{
  const offered = buildSpecFunction(testCase.path, { owner: testCase.owner });

  expect(findFunctionHome(shapes.name, offered)).toEqual(testCase.home);
});
