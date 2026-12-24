/** All active colleges must have their exact configured worker; inactive colleges
 * can be staged without credentials. Every configured ID must exist. The
 * supervisor still opens each bound worker with its real PostgreSQL login
 * before it allows the public gateway to listen. */
export function assertCollegeRuntimeBindings(
  colleges: readonly { id:number; status:string }[],
  bindings: ReadonlySet<number>
): void {
  const known=new Set(colleges.map(c=>c.id));
  if(!bindings.size || [...bindings].some(id=>!Number.isSafeInteger(id)||id<1||!known.has(id)) ||
    colleges.some(c=>!['active','suspended','archived'].includes(c.status)||(c.status==='active'&&!bindings.has(c.id)))) {
    throw new Error('Incomplete configured college binding');
  }
}
