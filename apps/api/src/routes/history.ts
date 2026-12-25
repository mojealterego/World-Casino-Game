import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { gameRounds, playerInventory, wallets } from '../db/schema.ts';

export async function registerHistoryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/v1/games/history', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const rounds = await db
      .select({
        id: gameRounds.id,
        gameType: gameRounds.gameType,
        protocolVersion: gameRounds.protocolVersion,
        nonce: gameRounds.nonce,
        serverSeedHash: gameRounds.serverSeedHash,
        clientSeed: gameRounds.clientSeed,
        betMinor: gameRounds.betMinor,
        payoutMinor: gameRounds.payoutMinor,
        netDeltaMinor: gameRounds.netDeltaMinor,
        result: gameRounds.result,
        createdAt: gameRounds.createdAt
      })
      .from(gameRounds)
      .where(eq(gameRounds.userId, request.user.sub))
      .orderBy(desc(gameRounds.createdAt))
      .limit(50);

    return reply.send({ rounds });
  });

  app.get('/v1/inventory', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const items = await db
      .select({
        id: playerInventory.id,
        roundId: playerInventory.roundId,
        caseId: playerInventory.caseId,
        itemId: playerInventory.itemId,
        shardId: playerInventory.shardId,
        rarity: playerInventory.rarity,
        createdAt: playerInventory.createdAt
      })
      .from(playerInventory)
      .where(eq(playerInventory.userId, request.user.sub))
      .orderBy(desc(playerInventory.createdAt))
      .limit(100);

    const [wallet] = await db
      .select({ currencyCode: wallets.currencyCode, balanceMinor: wallets.balanceMinor })
      .from(wallets)
      .where(eq(wallets.userId, request.user.sub))
      .limit(1);

    return reply.send({ items, wallet: wallet ?? null });
  });
}
