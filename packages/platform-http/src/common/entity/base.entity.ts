import { Column, CreateDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * 业务实体的抽象基类，内置主键和审计字段。
 * 业务实体继承此类即可自动获得 id / createdAt / updatedAt / createdBy / updatedBy。
 *
 * @example
 * ```ts
 * @Entity({ name: 'articles' })
 * export class ArticleEntity extends BaseEntity {
 *   @Column({ length: 200 }) title!: string;
 *   @Column('text') content!: string;
 * }
 * ```
 */
export abstract class BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'created_by', length: 128 })
  createdBy!: string;

  @Column({ name: 'updated_by', length: 128 })
  updatedBy!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
